use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, State, WindowEvent,
};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DesktopSettings {
    pub minimize_to_tray: bool,
}

#[derive(Debug, Serialize, Deserialize)]
struct SavedConfig {
    minimize_to_tray: bool,
}

pub struct AppState {
    pub minimize_to_tray: AtomicBool,
    pub auth_in_progress: std::sync::Arc<AtomicBool>,
    pub config_file: PathBuf,
}

const AUTH_IN_PROGRESS_ERROR: &str =
    "A browser sign-in is already in progress. Please complete or wait for the active sign-in window.";

struct AuthInFlightGuard {
    flag: std::sync::Arc<AtomicBool>,
}

impl AuthInFlightGuard {
    fn try_acquire(flag: &std::sync::Arc<AtomicBool>) -> Result<Self, String> {
        match flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire) {
            Ok(_) => Ok(Self {
                flag: std::sync::Arc::clone(flag),
            }),
            Err(_) => Err(AUTH_IN_PROGRESS_ERROR.to_string()),
        }
    }
}

impl Drop for AuthInFlightGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::Release);
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AuthTokens {
    pub id_token: String,
    pub access_token: Option<String>,
}

#[cfg(windows)]
#[link(name = "bcrypt")]
extern "system" {
    fn BCryptGenRandom(
        h_algorithm: *mut std::ffi::c_void,
        pb_buffer: *mut u8,
        cb_buffer: u32,
        dw_flags: u32,
    ) -> i32;
}

fn fill_csprng_bytes(buf: &mut [u8]) -> Result<(), String> {
    #[cfg(windows)]
    {
        let len = u32::try_from(buf.len())
            .map_err(|_| "CSPRNG buffer size exceeds u32::MAX".to_string())?;
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                buf.as_mut_ptr(),
                len,
                0x00000002, // BCRYPT_USE_SYSTEM_PREFERRED_RNG
            )
        };
        if status != 0 {
            return Err(format!(
                "Failed to generate cryptographically secure random state (BCryptGenRandom status: 0x{:08x})",
                status as u32
            ));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let mut file = fs::File::open("/dev/urandom").map_err(|e| {
            format!(
                "Failed to open CSPRNG source /dev/urandom for OAuth state: {}",
                e
            )
        })?;
        file.read_exact(buf).map_err(|e| {
            format!(
                "Failed to read cryptographically secure random bytes from /dev/urandom: {}",
                e
            )
        })
    }
}

fn generate_csrf_state_with<F>(fill_random: F) -> Result<String, String>
where
    F: FnOnce(&mut [u8]) -> Result<(), String>,
{
    let mut bytes = [0u8; 16];
    fill_random(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{:02x}", b)).collect())
}

fn generate_csrf_state() -> Result<String, String> {
    generate_csrf_state_with(fill_csprng_bytes)
}

fn url_decode(input: &str) -> String {
    let mut result = Vec::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && bytes[i + 1].is_ascii_hexdigit()
            && bytes[i + 2].is_ascii_hexdigit()
        {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(byte) = u8::from_str_radix(hex, 16) {
                    result.push(byte);
                    i += 3;
                    continue;
                }
            }
        }
        result.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&result).into_owned()
}

fn sanitize_error_text(raw: &str, max_chars: usize) -> String {
    let normalized: String = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return "Authorization failed or was cancelled.".to_string();
    }
    if max_chars == 0 {
        return "...".to_string();
    }
    let mut out = String::new();
    let mut count = 0usize;
    let mut truncated = false;
    for ch in trimmed.chars() {
        if count >= max_chars {
            truncated = true;
            break;
        }
        out.push(ch);
        count += 1;
    }
    if truncated {
        format!("{}...", out.trim_end())
    } else {
        out
    }
}

fn html_escape(input: &str) -> String {
    let mut escaped = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#x27;"),
            _ => escaped.push(ch),
        }
    }
    escaped
}

const ERROR_HTML_CSP: &str = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SUCCESS_HTML_CSP: &str = "default-src 'none'; script-src 'sha256-SyK8Lwv56bjrkWmQn0SXdhYhNtDdO/K7jYXcpwTnlLg='; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const NON_HTML_CSP: &str = "default-src 'none'; frame-ancestors 'none'";

fn build_html_response(status_line: &str, csp: &str, body: &str) -> String {
    format!(
        "{}\r\nContent-Type: text/html; charset=utf-8\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status_line,
        csp,
        body.len(),
        body
    )
}

fn build_empty_response(
    status_line: &str,
    extra_headers: &str,
    include_content_length: bool,
) -> String {
    let content_length_header = if include_content_length {
        "Content-Length: 0\r\n"
    } else {
        ""
    };
    format!(
        "{}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: {}\r\n{}{}Connection: close\r\n\r\n",
        status_line,
        NON_HTML_CSP,
        extra_headers,
        content_length_header
    )
}

const MAX_REQUEST_LINE_BYTES: usize = 32 * 1024; // 32 KiB
const MAX_HEADER_BYTES: usize = 64 * 1024; // 64 KiB
const READ_CHUNK_BYTES: usize = 4096; // 4 KiB
const DRAIN_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(50);
const DRAIN_MAX_BYTES: usize = 256 * 1024; // 256 KiB
const LOOPBACK_ACCEPT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
const HEADER_READ_DEADLINE: std::time::Duration = std::time::Duration::from_secs(3);
const SOCKET_WRITE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
const MAX_LOOPBACK_WORKERS: usize = 32;
const ACCEPT_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(10);
const WORKER_STACK_SIZE: usize = 256 * 1024;
const SERVICE_UNAVAILABLE_RESPONSE: &[u8] =
    b"HTTP/1.1 503 Service Unavailable\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

#[derive(Debug, PartialEq, Eq)]
enum HeaderReadError {
    EmptyConnection,
    IncompleteHeaders,
    UriTooLong,
    HeadersTooLarge,
    TimedOut,
    IoError,
}

#[derive(Debug)]
enum LoopbackDecision {
    RespondAndContinue { response: String },
    AuthError { response: String, error_message: String },
    AuthSuccess { response: String, tokens: AuthTokens },
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn find_header_terminator(buf: &[u8], search_from: usize) -> Option<usize> {
    if buf.len() < 4 {
        return None;
    }
    let start = search_from.saturating_sub(3);
    buf[start..]
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|rel| start + rel)
}

fn read_http_headers_with_deadline<R: Read, F>(
    reader: &mut R,
    total_deadline: std::time::Duration,
    mut before_read: F,
) -> Result<Vec<u8>, HeaderReadError>
where
    F: FnMut(&mut R, std::time::Duration),
{
    let deadline = std::time::Instant::now() + total_deadline;
    let mut buf = Vec::with_capacity(READ_CHUNK_BYTES);
    let mut chunk = [0u8; READ_CHUNK_BYTES];
    let mut first_line_end: Option<usize> = None;

    loop {
        let now = std::time::Instant::now();
        if now >= deadline {
            return Err(HeaderReadError::TimedOut);
        }

        let remaining_cap = MAX_HEADER_BYTES.saturating_sub(buf.len());
        if remaining_cap == 0 {
            return Err(if first_line_end.is_none() {
                HeaderReadError::UriTooLong
            } else {
                HeaderReadError::HeadersTooLarge
            });
        }
        let max_read = READ_CHUNK_BYTES.min(remaining_cap);

        let remaining = deadline.saturating_duration_since(now);
        before_read(reader, remaining);

        match reader.read(&mut chunk[..max_read]) {
            Ok(0) => {
                return Err(if buf.is_empty() {
                    HeaderReadError::EmptyConnection
                } else {
                    HeaderReadError::IncompleteHeaders
                });
            }
            Ok(n) => {
                let prev_len = buf.len();
                buf.extend_from_slice(&chunk[..n]);

                if first_line_end.is_none() {
                    if let Some(rel_lf) = buf[prev_len..].iter().position(|&b| b == b'\n') {
                        let lf_idx = prev_len + rel_lf;
                        let line_len = if lf_idx > 0 && buf[lf_idx - 1] == b'\r' {
                            lf_idx - 1
                        } else {
                            lf_idx
                        };
                        if line_len > MAX_REQUEST_LINE_BYTES {
                            return Err(HeaderReadError::UriTooLong);
                        }
                        first_line_end = Some(lf_idx);
                    } else if buf.len() >= MAX_REQUEST_LINE_BYTES + 2 {
                        return Err(HeaderReadError::UriTooLong);
                    }
                }

                if let Some(header_end) = find_header_terminator(&buf, prev_len) {
                    if header_end + 4 > MAX_HEADER_BYTES {
                        return Err(HeaderReadError::HeadersTooLarge);
                    }
                    buf.truncate(header_end);
                    return Ok(buf);
                }

                if buf.len() >= MAX_HEADER_BYTES {
                    return Err(HeaderReadError::HeadersTooLarge);
                }

                if std::time::Instant::now() >= deadline {
                    return Err(HeaderReadError::TimedOut);
                }
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(ref e)
                if e.kind() == std::io::ErrorKind::TimedOut
                    || e.kind() == std::io::ErrorKind::WouldBlock =>
            {
                return Err(HeaderReadError::TimedOut);
            }
            Err(_) => return Err(HeaderReadError::IoError),
        }
    }
}

fn read_http_headers_from_stream(
    stream: &mut std::net::TcpStream,
    total_deadline: std::time::Duration,
) -> Result<Vec<u8>, HeaderReadError> {
    let existing_timeout = stream.read_timeout().ok().flatten();
    read_http_headers_with_deadline(stream, total_deadline, |s, remaining| {
        let clamped = existing_timeout
            .map_or(remaining, |t| t.min(remaining))
            .max(std::time::Duration::from_millis(1));
        let _ = s.set_read_timeout(Some(clamped));
    })
}

#[cfg(test)]
fn read_http_headers<R: Read>(reader: &mut R) -> Result<Vec<u8>, HeaderReadError> {
    read_http_headers_with_deadline(reader, HEADER_READ_DEADLINE, |_, _| {})
}

fn format_header_error_response(err: &HeaderReadError) -> Option<String> {
    match err {
        HeaderReadError::UriTooLong => {
            let body = "<!DOCTYPE html><html><body style='font-family:sans-serif;background:#0f172a;color:#f87171;text-align:center;padding:50px;'><h2>414 URI Too Long</h2><p>Authorization callback URI exceeded the maximum allowed length.</p></body></html>";
            Some(build_html_response(
                "HTTP/1.1 414 URI Too Long",
                ERROR_HTML_CSP,
                body,
            ))
        }
        HeaderReadError::HeadersTooLarge => {
            let body = "<!DOCTYPE html><html><body style='font-family:sans-serif;background:#0f172a;color:#f87171;text-align:center;padding:50px;'><h2>431 Request Header Fields Too Large</h2><p>Request headers exceeded the maximum allowed size.</p></body></html>";
            Some(build_html_response(
                "HTTP/1.1 431 Request Header Fields Too Large",
                ERROR_HTML_CSP,
                body,
            ))
        }
        HeaderReadError::TimedOut => Some(build_empty_response(
            "HTTP/1.1 408 Request Timeout",
            "",
            true,
        )),
        HeaderReadError::IncompleteHeaders => Some(build_empty_response(
            "HTTP/1.1 400 Bad Request",
            "",
            true,
        )),
        HeaderReadError::EmptyConnection | HeaderReadError::IoError => None,
    }
}

fn is_http_tchar(b: u8) -> bool {
    b.is_ascii_alphanumeric()
        || matches!(
            b,
            b'!' | b'#'
                | b'$'
                | b'%'
                | b'&'
                | b'\''
                | b'*'
                | b'+'
                | b'-'
                | b'.'
                | b'^'
                | b'_'
                | b'`'
                | b'|'
                | b'~'
        )
}

fn is_valid_http_method_token(method: &str) -> bool {
    !method.is_empty() && method.bytes().all(is_http_tchar)
}

fn is_valid_request_target(method: &str, target: &str) -> bool {
    !target.is_empty()
        && target.bytes().all(|b| b.is_ascii_graphic())
        && (target.starts_with('/') || (method == "OPTIONS" && target == "*"))
}

fn handle_loopback_request(header_bytes: &[u8], expected_state: &str) -> LoopbackDecision {
    let request_line_bytes = match find_subsequence(header_bytes, b"\r\n") {
        Some(idx) => &header_bytes[..idx],
        None => header_bytes,
    };

    if request_line_bytes.contains(&b'\r') || request_line_bytes.contains(&b'\n') {
        return LoopbackDecision::RespondAndContinue {
            response: build_empty_response("HTTP/1.1 400 Bad Request", "", true),
        };
    }

    let first_line = match std::str::from_utf8(request_line_bytes) {
        Ok(line) => line,
        Err(_) => {
            return LoopbackDecision::RespondAndContinue {
                response: build_empty_response("HTTP/1.1 400 Bad Request", "", true),
            };
        }
    };

    let parts: Vec<&str> = first_line.split(' ').collect();
    if parts.len() != 3 {
        return LoopbackDecision::RespondAndContinue {
            response: build_empty_response("HTTP/1.1 400 Bad Request", "", true),
        };
    }

    let method = parts[0];
    let path = parts[1];
    let version = parts[2];

    if !is_valid_http_method_token(method)
        || !is_valid_request_target(method, path)
        || (version != "HTTP/1.1" && version != "HTTP/1.0")
    {
        return LoopbackDecision::RespondAndContinue {
            response: build_empty_response("HTTP/1.1 400 Bad Request", "", true),
        };
    }

    if method == "OPTIONS" {
        return LoopbackDecision::RespondAndContinue {
            response: build_empty_response("HTTP/1.1 204 No Content", "", false),
        };
    }

    if method != "GET" {
        return LoopbackDecision::RespondAndContinue {
            response: build_empty_response(
                "HTTP/1.1 405 Method Not Allowed",
                "Allow: GET, OPTIONS\r\n",
                true,
            ),
        };
    }

    // Favicon requests
    if path.starts_with("/favicon") {
        return LoopbackDecision::RespondAndContinue {
            response: build_empty_response("HTTP/1.1 404 Not Found", "", true),
        };
    }

    if !path.starts_with("/callback?") && path != "/callback" {
        return LoopbackDecision::RespondAndContinue {
            response: build_empty_response("HTTP/1.1 400 Bad Request", "", true),
        };
    }

    // Parse query parameters
    let query_str = path.split_once('?').map(|x| x.1).unwrap_or("");
    let mut param_state = None;
    let mut param_id_token = None;
    let mut param_access_token = None;
    let mut param_error = None;

    for pair in query_str.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        let val = url_decode(v);
        match k {
            "state" => param_state = Some(val),
            "idToken" | "id_token" => param_id_token = Some(val),
            "accessToken" | "access_token" => param_access_token = Some(val),
            "error" => param_error = Some(val),
            _ => {}
        }
    }

    // Anti-CSRF verification
    if param_state.as_deref() != Some(expected_state) {
        let body = "<!DOCTYPE html><html><body style='font-family:sans-serif;background:#0f172a;color:#f87171;text-align:center;padding:50px;'><h2>Security Error</h2><p>CSRF state parameter mismatch. Authorization rejected.</p></body></html>";
        let resp = build_html_response("HTTP/1.1 403 Forbidden", ERROR_HTML_CSP, body);
        // Non-matching state does not kill listener; continue waiting for legitimate callback
        return LoopbackDecision::RespondAndContinue { response: resp };
    }

    if let Some(err) = param_error {
        let safe_err = sanitize_error_text(&err, 256);
        let escaped_err = html_escape(&safe_err);
        let body = format!("<!DOCTYPE html><html><body style='font-family:sans-serif;background:#0f172a;color:#f87171;text-align:center;padding:50px;'><h2>Authentication Error</h2><p>{}</p></body></html>", escaped_err);
        let resp = build_html_response("HTTP/1.1 400 Bad Request", ERROR_HTML_CSP, &body);
        return LoopbackDecision::AuthError {
            response: resp,
            error_message: format!("Browser authentication error: {}", safe_err),
        };
    }

    let id_token = param_id_token.unwrap_or_default();
    let access_token = param_access_token.filter(|s| !s.is_empty());

    if id_token.is_empty() && access_token.is_none() {
        let body = "<!DOCTYPE html><html><body style='font-family:sans-serif;background:#0f172a;color:#f87171;text-align:center;padding:50px;'><h2>Missing Token</h2><p>No authorization tokens received from sign-in.</p></body></html>";
        let resp = build_html_response("HTTP/1.1 400 Bad Request", ERROR_HTML_CSP, body);
        return LoopbackDecision::RespondAndContinue { response: resp };
    }

    let body = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AIO Calender MK2 - Sign-in Complete</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #0f172a;
      color: #f8fafc;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 1.5rem;
    }
    .card {
      background: #1e293b;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 1.25rem;
      padding: 2.5rem 2rem;
      max-width: 440px;
      width: 100%;
      text-align: center;
      box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5);
    }
    .icon-wrap {
      width: 4rem;
      height: 4rem;
      background: rgba(34, 197, 94, 0.15);
      border: 1px solid rgba(34, 197, 94, 0.3);
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 1.5rem auto;
      color: #4ade80;
    }
    h1 {
      font-size: 1.5rem;
      font-weight: 700;
      letter-spacing: -0.025em;
      margin-bottom: 0.5rem;
      color: #ffffff;
    }
    p {
      color: #94a3b8;
      font-size: 0.95rem;
      line-height: 1.5;
      margin-bottom: 1.75rem;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      background: rgba(59, 130, 246, 0.15);
      color: #60a5fa;
      border: 1px solid rgba(59, 130, 246, 0.25);
      font-size: 0.8rem;
      font-weight: 600;
      padding: 0.4rem 0.85rem;
      border-radius: 9999px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon-wrap">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M20 6 9 17l-5-5"/>
      </svg>
    </div>
    <h1>Sign-in Successful!</h1>
    <p>You have authenticated with AIO Calender MK2. You may now close this browser tab and return to the application.</p>
    <div class="badge">
      <span>&#10003; Return to AIO Calender MK2</span>
    </div>
  </div>
  <script>setTimeout(() => { try { window.close(); } catch (e) {} }, 1200);</script>
</body>
</html>"#;

    let resp = build_html_response("HTTP/1.1 200 OK", SUCCESS_HTML_CSP, body);

    LoopbackDecision::AuthSuccess {
        response: resp,
        tokens: AuthTokens {
            id_token,
            access_token,
        },
    }
}

fn write_http_response_and_close(
    stream: &mut std::net::TcpStream,
    response: &[u8],
    drain_unread: bool,
) {
    let _ = stream.write_all(response);
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
    if drain_unread {
        let _ = stream.set_read_timeout(Some(DRAIN_TIMEOUT));
        let drain_start = std::time::Instant::now();
        let mut drained = 0usize;
        let mut drain_buf = [0u8; READ_CHUNK_BYTES];
        while drained < DRAIN_MAX_BYTES && drain_start.elapsed() < DRAIN_TIMEOUT {
            match stream.read(&mut drain_buf) {
                Ok(0) => break,
                Ok(n) => drained += n,
                Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    }
}

fn process_loopback_connection_with_deadline(
    stream: &mut std::net::TcpStream,
    expected_state: &str,
    header_deadline: std::time::Duration,
) -> Option<Result<AuthTokens, String>> {
    let header_bytes = match read_http_headers_from_stream(stream, header_deadline) {
        Ok(bytes) => bytes,
        Err(err) => {
            if let Some(resp) = format_header_error_response(&err) {
                write_http_response_and_close(stream, resp.as_bytes(), true);
            } else {
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }
            return None;
        }
    };

    match handle_loopback_request(&header_bytes, expected_state) {
        LoopbackDecision::RespondAndContinue { response } => {
            write_http_response_and_close(stream, response.as_bytes(), false);
            None
        }
        LoopbackDecision::AuthError {
            response,
            error_message,
        } => {
            write_http_response_and_close(stream, response.as_bytes(), false);
            Some(Err(error_message))
        }
        LoopbackDecision::AuthSuccess { response, tokens } => {
            write_http_response_and_close(stream, response.as_bytes(), false);
            Some(Ok(tokens))
        }
    }
}

#[cfg(test)]
fn process_loopback_connection(
    stream: &mut std::net::TcpStream,
    expected_state: &str,
) -> Option<Result<AuthTokens, String>> {
    process_loopback_connection_with_deadline(stream, expected_state, HEADER_READ_DEADLINE)
}

struct AuthSessionState {
    result: std::sync::Mutex<Option<Result<AuthTokens, String>>>,
    notify: std::sync::Condvar,
    shutting_down: AtomicBool,
    active_workers: std::sync::atomic::AtomicUsize,
}

impl AuthSessionState {
    fn new() -> Self {
        Self {
            result: std::sync::Mutex::new(None),
            notify: std::sync::Condvar::new(),
            shutting_down: AtomicBool::new(false),
            active_workers: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    fn record_terminal_result(&self, terminal: Result<AuthTokens, String>) {
        let mut guard = self.result.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(terminal);
            self.notify.notify_all();
        }
    }
}

struct WorkerSlotGuard {
    session: std::sync::Arc<AuthSessionState>,
}

impl WorkerSlotGuard {
    fn try_acquire(
        session: &std::sync::Arc<AuthSessionState>,
        max_workers: usize,
    ) -> Option<Self> {
        if max_workers == 0 {
            return None;
        }
        let mut current = session.active_workers.load(Ordering::Acquire);
        loop {
            if current >= max_workers {
                return None;
            }
            match session.active_workers.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Some(Self {
                        session: std::sync::Arc::clone(session),
                    });
                }
                Err(observed) => current = observed,
            }
        }
    }
}

impl Drop for WorkerSlotGuard {
    fn drop(&mut self) {
        self.session.active_workers.fetch_sub(1, Ordering::AcqRel);
    }
}

fn reject_overloaded_stream(mut stream: std::net::TcpStream) {
    let _ = stream.set_nonblocking(true);
    let _ = stream.write_all(SERVICE_UNAVAILABLE_RESPONSE);
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);

    let mut drain_buf = [0u8; READ_CHUNK_BYTES];
    let mut drained = 0usize;
    while drained < 64 * 1024 {
        match stream.read(&mut drain_buf) {
            Ok(0) => break,
            Ok(n) => drained += n,
            Err(_) => break,
        }
    }
}

fn run_loopback_auth_server(
    listener: std::net::TcpListener,
    expected_state: &str,
    accept_timeout: std::time::Duration,
    header_deadline: std::time::Duration,
    max_workers: usize,
) -> Result<AuthTokens, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;

    let session = std::sync::Arc::new(AuthSessionState::new());
    let acceptor_session = std::sync::Arc::clone(&session);
    let expected_state_owned = expected_state.to_string();

    let acceptor_handle = std::thread::Builder::new()
        .name("oauth-loopback-acceptor".to_string())
        .spawn(move || {
            while !acceptor_session.shutting_down.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if acceptor_session.shutting_down.load(Ordering::Acquire) {
                            reject_overloaded_stream(stream);
                            break;
                        }

                        let Some(guard) = WorkerSlotGuard::try_acquire(&acceptor_session, max_workers)
                        else {
                            reject_overloaded_stream(stream);
                            continue;
                        };

                        let fallback_stream = stream.try_clone().ok();
                        let worker_session = std::sync::Arc::clone(&acceptor_session);
                        let worker_state = expected_state_owned.clone();

                        let spawn_res = std::thread::Builder::new()
                            .name("oauth-loopback-worker".to_string())
                            .stack_size(WORKER_STACK_SIZE)
                            .spawn(move || {
                                let _guard = guard;
                                let _ = stream.set_nonblocking(false);
                                let _ = stream.set_write_timeout(Some(SOCKET_WRITE_TIMEOUT));

                                if let Some(terminal) = process_loopback_connection_with_deadline(
                                    &mut stream,
                                    &worker_state,
                                    header_deadline,
                                ) {
                                    worker_session.record_terminal_result(terminal);
                                }
                            });

                        if spawn_res.is_err() {
                            if let Some(fallback) = fallback_stream {
                                reject_overloaded_stream(fallback);
                            }
                        }
                    }
                    Err(ref e)
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::WouldBlock
                                | std::io::ErrorKind::ConnectionAborted
                                | std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::Interrupted
                        ) =>
                    {
                        std::thread::sleep(ACCEPT_POLL_INTERVAL);
                    }
                    Err(e) => {
                        acceptor_session
                            .record_terminal_result(Err(format!("Socket accept error: {}", e)));
                        break;
                    }
                }
            }
        })
        .map_err(|e| format!("Failed to start loopback acceptor thread: {}", e))?;

    let deadline = std::time::Instant::now() + accept_timeout;
    let mut guard = session.result.lock().unwrap_or_else(|e| e.into_inner());
    while guard.is_none() {
        let now = std::time::Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline.saturating_duration_since(now);
        let (next_guard, _) = session
            .notify
            .wait_timeout(guard, remaining)
            .unwrap_or_else(|e| e.into_inner());
        guard = next_guard;
    }
    let outcome = guard.take();
    drop(guard);

    session.shutting_down.store(true, Ordering::Release);
    let _ = acceptor_handle.join();

    let final_outcome = outcome.or_else(|| {
        session
            .result
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
    });

    match final_outcome {
        Some(res) => res,
        None => Err("Sign-in timed out after 120 seconds. Please try again.".to_string()),
    }
}

fn launch_system_browser(auth_url: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", auth_url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to launch system browser: {}", e))
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(auth_url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to launch system browser: {}", e))
    }
}

fn run_auth_session_with_guard_and_rng<R, F>(
    guard: AuthInFlightGuard,
    accept_timeout: std::time::Duration,
    header_deadline: std::time::Duration,
    max_workers: usize,
    generate_state: R,
    launch_browser: F,
) -> Result<AuthTokens, String>
where
    R: FnOnce() -> Result<String, String>,
    F: FnOnce(&str) -> Result<(), String>,
{
    let _guard = guard;
    let state = generate_state()?;
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to bind local loopback listener: {}", e))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    let auth_url = format!(
        "https://aio-calender-mk2.vercel.app/desktop-auth.html?port={}&state={}",
        port, state
    );

    launch_browser(&auth_url)?;

    run_loopback_auth_server(
        listener,
        &state,
        accept_timeout,
        header_deadline,
        max_workers,
    )
}

fn run_auth_session_with_guard<F>(
    guard: AuthInFlightGuard,
    accept_timeout: std::time::Duration,
    header_deadline: std::time::Duration,
    max_workers: usize,
    launch_browser: F,
) -> Result<AuthTokens, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    run_auth_session_with_guard_and_rng(
        guard,
        accept_timeout,
        header_deadline,
        max_workers,
        generate_csrf_state,
        launch_browser,
    )
}

#[cfg(test)]
fn run_guarded_auth_session<F>(
    auth_in_progress: &std::sync::Arc<AtomicBool>,
    accept_timeout: std::time::Duration,
    header_deadline: std::time::Duration,
    max_workers: usize,
    launch_browser: F,
) -> Result<AuthTokens, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    let guard = AuthInFlightGuard::try_acquire(auth_in_progress)?;
    run_auth_session_with_guard(
        guard,
        accept_timeout,
        header_deadline,
        max_workers,
        launch_browser,
    )
}

#[tauri::command]
async fn start_system_browser_auth(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AuthTokens, String> {
    let guard = AuthInFlightGuard::try_acquire(&state.auth_in_progress)?;
    tauri::async_runtime::spawn_blocking(move || {
        let tokens = run_auth_session_with_guard(
            guard,
            LOOPBACK_ACCEPT_TIMEOUT,
            HEADER_READ_DEADLINE,
            MAX_LOOPBACK_WORKERS,
            launch_system_browser,
        )?;

        // Restore & focus main desktop window
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_always_on_top(true);
            let _ = window.set_focus();
            let _ = window.set_always_on_top(false);
        }

        Ok(tokens)
    })
    .await
    .map_err(|e| format!("Authentication task failed: {}", e))?
}

#[tauri::command]
fn get_desktop_settings(
    state: State<'_, AppState>,
) -> Result<DesktopSettings, String> {
    let minimize_to_tray = state.minimize_to_tray.load(Ordering::SeqCst);
    Ok(DesktopSettings {
        minimize_to_tray,
    })
}

#[tauri::command]
fn set_minimize_to_tray(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    state.minimize_to_tray.store(enabled, Ordering::SeqCst);
    let config = SavedConfig {
        minimize_to_tray: enabled,
    };
    if let Ok(json) = serde_json::to_string_pretty(&config) {
        let _ = fs::write(&state.config_file, json);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    {
        let current_args = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        if !current_args.contains("ElasticOverscroll") {
            let flag = "--disable-features=ElasticOverscroll";
            let new_args = if current_args.trim().is_empty() {
                flag.to_string()
            } else {
                format!("{} {}", current_args, flag)
            };
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", new_args);
        }
    }

    tauri::Builder::default()
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let _ = fs::create_dir_all(&config_dir);
            let config_file = config_dir.join("desktop-config.json");

            let mut initial_minimize_to_tray = true;
            if config_file.exists() {
                if let Ok(content) = fs::read_to_string(&config_file) {
                    if let Ok(saved) = serde_json::from_str::<SavedConfig>(&content) {
                        initial_minimize_to_tray = saved.minimize_to_tray;
                    }
                }
            }

            app.manage(AppState {
                minimize_to_tray: AtomicBool::new(initial_minimize_to_tray),
                auth_in_progress: std::sync::Arc::new(AtomicBool::new(false)),
                config_file,
            });

            let show_i = MenuItem::with_id(app, "show", "Open AIO Calender MK2", true, None::<&str>)?;
            let reload_i = MenuItem::with_id(app, "reload", "Reload / Back to App", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Exit Application", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_i, &reload_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .show_menu_on_left_click(false);

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _tray = tray_builder
                .on_tray_icon_event(|tray, event| {
                    match event {
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                        | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        } => {
                            let app = tray.app_handle();
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.unminimize();
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                        _ => {}
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "reload" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                            let _ = window.reload();
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_background_color(Some(tauri::window::Color(10, 10, 12, 255)));
                let _ = window.show();
                let _ = window.set_focus();
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if state.minimize_to_tray.load(Ordering::SeqCst) {
                    let _ = window.hide();
                    api.prevent_close();
                } else {
                    window.app_handle().exit(0);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_settings,
            set_minimize_to_tray,
            start_system_browser_auth
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_generate_csrf_state_length_and_uniqueness() {
        let s1 = generate_csrf_state().expect("CSPRNG state 1 should succeed");
        let s2 = generate_csrf_state().expect("CSPRNG state 2 should succeed");
        assert_eq!(s1.len(), 32);
        assert_eq!(s2.len(), 32);
        assert_ne!(s1, s2);
        assert!(s1.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert!(s2.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }

    #[test]
    fn test_p23_csprng_fail_closed_and_guard_release() {
        let err = generate_csrf_state_with(|_| Err("simulated CSPRNG failure".to_string()))
            .expect_err("CSPRNG error must fail closed without SystemTime fallback");
        assert_eq!(err, "simulated CSPRNG failure");

        let deterministic = generate_csrf_state_with(|buf| {
            buf.fill(0x5a);
            Ok(())
        })
        .expect("Valid RNG closure should format 32 lowercase hex chars");
        assert_eq!(deterministic, "5a".repeat(16));

        let mut buf1 = [0u8; 16];
        let mut buf2 = [0u8; 16];
        fill_csprng_bytes(&mut buf1).expect("OS CSPRNG call 1 should succeed");
        fill_csprng_bytes(&mut buf2).expect("OS CSPRNG call 2 should succeed");
        assert_ne!(buf1, buf2);

        let auth_in_progress = std::sync::Arc::new(AtomicBool::new(false));
        let guard = AuthInFlightGuard::try_acquire(&auth_in_progress)
            .expect("Guard should acquire cleanly");
        assert!(auth_in_progress.load(Ordering::Acquire));

        let mut browser_launched = false;
        let session_err = run_auth_session_with_guard_and_rng(
            guard,
            std::time::Duration::from_secs(2),
            std::time::Duration::from_secs(1),
            MAX_LOOPBACK_WORKERS,
            || generate_csrf_state_with(|_| Err("BCryptGenRandom failed: 0xc0000001".to_string())),
            |_url| {
                browser_launched = true;
                Ok(())
            },
        )
        .expect_err("Auth session must fail closed when CSPRNG fails");

        assert_eq!(session_err, "BCryptGenRandom failed: 0xc0000001");
        assert!(
            !browser_launched,
            "Browser must never launch when CSPRNG fails"
        );
        assert!(
            !auth_in_progress.load(Ordering::Acquire),
            "AuthInFlightGuard must drop and reset auth_in_progress on CSPRNG error"
        );

        let reacquired = AuthInFlightGuard::try_acquire(&auth_in_progress)
            .expect("Guard must be reusable after CSPRNG error");
        drop(reacquired);
        assert!(!auth_in_progress.load(Ordering::Acquire));
    }

    #[test]
    fn test_url_decode() {
        assert_eq!(url_decode("hello%20world"), "hello world");
        assert_eq!(url_decode("a+b+c"), "a+b+c");
        assert_eq!(url_decode("token%3D%3D"), "token==");
        assert_eq!(url_decode("no_special"), "no_special");
        assert_eq!(url_decode("%2F%3F%26%3D"), "/?&=");
        assert_eq!(url_decode("trailing%"), "trailing%");
        assert_eq!(url_decode("trailing%2"), "trailing%2");
        assert_eq!(url_decode("%C3%A9"), "é");
    }

    #[test]
    fn test_p23_url_decode_strict_percent_only_and_loopback_plus_preservation() {
        assert_eq!(url_decode("a+b+c"), "a+b+c");
        assert_eq!(url_decode("+++"), "+++");
        assert_eq!(url_decode("a%2Bb%2bc%20d"), "a+b+c d");
        assert_eq!(url_decode("%+1"), "%+1");
        assert_eq!(url_decode("%-1"), "%-1");
        assert_eq!(url_decode("%ZZ"), "%ZZ");
        assert_eq!(url_decode("%0g"), "%0g");
        assert_eq!(url_decode("%%20"), "% ");
        assert_eq!(url_decode("trailing%"), "trailing%");
        assert_eq!(url_decode("trailing%2"), "trailing%2");
        assert_eq!(url_decode("%C3%A9%F0%9F%94%92"), "é🔒");
        assert_eq!(url_decode("bad%FFutf8"), "bad\u{FFFD}utf8");

        let state = "p23_url_decode_state_0123456789ab";
        let req_tokens = format!(
            "GET /callback?state={}&idToken=id+tok%2B123%2Fabc%3D&accessToken=acc%2B456+789 HTTP/1.1",
            state
        );
        match handle_loopback_request(req_tokens.as_bytes(), state) {
            LoopbackDecision::AuthSuccess { response, tokens } => {
                assert!(response.starts_with("HTTP/1.1 200 OK\r\n"));
                assert_eq!(tokens.id_token, "id+tok+123/abc=");
                assert_eq!(tokens.access_token.as_deref(), Some("acc+456+789"));
            }
            other => panic!("Expected AuthSuccess, got {:?}", other),
        }

        let req_error = format!(
            "GET /callback?state={}&error=err+plus%2Bencoded%20space HTTP/1.1",
            state
        );
        match handle_loopback_request(req_error.as_bytes(), state) {
            LoopbackDecision::AuthError {
                response,
                error_message,
            } => {
                assert!(response.starts_with("HTTP/1.1 400 Bad Request\r\n"));
                assert_eq!(
                    error_message,
                    "Browser authentication error: err+plus+encoded space"
                );
            }
            other => panic!("Expected AuthError, got {:?}", other),
        }
    }

    #[test]
    fn test_query_parsing_and_token_extraction() {
        let path = "/callback?idToken=test_id_token&accessToken=test_access_token&state=test_state_123";
        let query_str = path.split_once('?').map(|x| x.1).unwrap_or("");
        let mut param_state = None;
        let mut param_id_token = None;
        let mut param_access_token = None;

        for pair in query_str.split('&') {
            if pair.is_empty() { continue; }
            let (k, v) = match pair.split_once('=') {
                Some((k, v)) => (k, v),
                None => (pair, ""),
            };
            let val = url_decode(v);
            match k {
                "state" => param_state = Some(val),
                "idToken" | "id_token" => param_id_token = Some(val),
                "accessToken" | "access_token" => param_access_token = Some(val),
                _ => {}
            }
        }

        assert_eq!(param_state.as_deref(), Some("test_state_123"));
        assert_eq!(param_id_token.as_deref(), Some("test_id_token"));
        assert_eq!(param_access_token.as_deref(), Some("test_access_token"));
    }

    #[test]
    fn test_loopback_socket_communication_end_to_end() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").expect("Failed to bind test listener");
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();

        let state = "expected_csrf_state_nonce_123456";

        // Spawn client simulation in background thread
        let client_thread = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port))
                .expect("Failed to connect client to loopback");
            
            let request = format!(
                "GET /callback?idToken=valid_jwt_id_token_xyz&accessToken=valid_oauth_access_token_abc&state={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                state, port
            );
            client.write_all(request.as_bytes()).expect("Failed to write request");
            client.flush().unwrap();

            let mut response = String::new();
            client.read_to_string(&mut response).expect("Failed to read response");
            response
        });

        // Server accept & handle loop
        let start = std::time::Instant::now();
        let mut handled = false;
        let mut received_id = String::new();
        let mut received_access = String::new();

        while start.elapsed() < std::time::Duration::from_secs(5) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream.set_read_timeout(Some(std::time::Duration::from_secs(2))).unwrap();
                    stream.set_write_timeout(Some(std::time::Duration::from_secs(2))).unwrap();

                    let mut buffer = [0u8; 4096];
                    let mut total_read = 0;
                    while total_read < buffer.len() {
                        match stream.read(&mut buffer[total_read..]) {
                            Ok(0) => break,
                            Ok(n) => {
                                total_read += n;
                                if buffer[..total_read].windows(4).any(|w| w == b"\r\n\r\n") {
                                    break;
                                }
                            }
                            Err(_) => break,
                        }
                    }

                    let request_str = String::from_utf8_lossy(&buffer[..total_read]);
                    let first_line = request_str.lines().next().unwrap_or("");
                    let parts: Vec<&str> = first_line.split_whitespace().collect();
                    assert!(parts.len() >= 2);
                    let path = parts[1];

                    let query_str = path.split_once('?').map(|x| x.1).unwrap_or("");
                    for pair in query_str.split('&') {
                        let (k, v) = match pair.split_once('=') {
                            Some((k, v)) => (k, v),
                            None => (pair, ""),
                        };
                        let val = url_decode(v);
                        match k {
                            "idToken" => received_id = val,
                            "accessToken" => received_access = val,
                            _ => {}
                        }
                    }

                    let resp = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK";
                    stream.write_all(resp.as_bytes()).unwrap();
                    stream.flush().unwrap();
                    handled = true;
                    break;
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                Err(e) => panic!("Accept error: {}", e),
            }
        }

        assert!(handled, "Server should have handled the callback request");
        assert_eq!(received_id, "valid_jwt_id_token_xyz");
        assert_eq!(received_access, "valid_oauth_access_token_abc");

        let response = client_thread.join().expect("Client thread failed");
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.ends_with("OK"));
    }

    enum MockReadStep {
        Bytes(Vec<u8>),
        Delay(std::time::Duration),
        Err(std::io::ErrorKind),
        Eof,
    }

    struct ScriptedReader {
        steps: std::collections::VecDeque<MockReadStep>,
    }

    impl ScriptedReader {
        fn from_chunks(chunks: Vec<&[u8]>) -> Self {
            let steps = chunks
                .into_iter()
                .map(|c| MockReadStep::Bytes(c.to_vec()))
                .collect();
            Self { steps }
        }

        fn from_fixed_chunk_size(data: &[u8], chunk_size: usize) -> Self {
            let steps = data
                .chunks(chunk_size)
                .map(|c| MockReadStep::Bytes(c.to_vec()))
                .collect();
            Self { steps }
        }
    }

    impl std::io::Read for ScriptedReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            loop {
                match self.steps.pop_front() {
                    None | Some(MockReadStep::Eof) => return Ok(0),
                    Some(MockReadStep::Delay(dur)) => {
                        std::thread::sleep(dur);
                        continue;
                    }
                    Some(MockReadStep::Err(kind)) => {
                        return Err(std::io::Error::new(kind, "mock error"))
                    }
                    Some(MockReadStep::Bytes(mut chunk)) => {
                        let take = buf.len().min(chunk.len());
                        buf[..take].copy_from_slice(&chunk[..take]);
                        if take < chunk.len() {
                            let rest = chunk.split_off(take);
                            self.steps.push_front(MockReadStep::Bytes(rest));
                        }
                        return Ok(take);
                    }
                }
            }
        }
    }

    #[test]
    fn test_read_http_headers_chunked_and_split_terminator() {
        let req = b"GET /callback?state=s1&idToken=tok1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";

        // 1-byte chunks
        let mut r1 = ScriptedReader::from_fixed_chunk_size(req, 1);
        let h1 = read_http_headers(&mut r1).expect("1-byte chunked read should succeed");
        assert_eq!(h1, &req[..req.len() - 4]);

        // 10-byte chunks
        let mut r10 = ScriptedReader::from_fixed_chunk_size(req, 10);
        let h10 = read_http_headers(&mut r10).expect("10-byte chunked read should succeed");
        assert_eq!(h10, &req[..req.len() - 4]);

        // Split right across \r\n\r + \n
        let mut r_split_3_1 = ScriptedReader::from_chunks(vec![
            b"GET /callback?state=s1&idToken=tok1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r",
            b"\n",
        ]);
        let h_split_3_1 = read_http_headers(&mut r_split_3_1).expect("3+1 split should succeed");
        assert_eq!(h_split_3_1, &req[..req.len() - 4]);

        // Split right across \r\n + \r\n
        let mut r_split_2_2 = ScriptedReader::from_chunks(vec![
            b"GET /callback?state=s1&idToken=tok1 HTTP/1.1\r\nHost: 127.0.0.1\r\n",
            b"\r\n",
        ]);
        let h_split_2_2 = read_http_headers(&mut r_split_2_2).expect("2+2 split should succeed");
        assert_eq!(h_split_2_2, &req[..req.len() - 4]);
    }

    #[test]
    fn test_read_http_headers_retries_interrupted() {
        let mut reader = ScriptedReader {
            steps: std::collections::VecDeque::from(vec![
                MockReadStep::Err(std::io::ErrorKind::Interrupted),
                MockReadStep::Bytes(b"GET /callback?state=abc&idToken=xyz ".to_vec()),
                MockReadStep::Err(std::io::ErrorKind::Interrupted),
                MockReadStep::Bytes(b"HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".to_vec()),
            ]),
        };
        let headers = read_http_headers(&mut reader).expect("Interrupted should be retried");
        assert_eq!(
            headers,
            b"GET /callback?state=abc&idToken=xyz HTTP/1.1\r\nHost: 127.0.0.1"
        );
    }

    #[test]
    fn test_read_http_headers_timeout_and_wouldblock_never_parsed() {
        let mut r_timeout = ScriptedReader {
            steps: std::collections::VecDeque::from(vec![
                MockReadStep::Bytes(b"GET /callback?state=valid&idToken=abc".to_vec()),
                MockReadStep::Err(std::io::ErrorKind::TimedOut),
            ]),
        };
        assert_eq!(
            read_http_headers(&mut r_timeout),
            Err(HeaderReadError::TimedOut)
        );

        let mut r_wouldblock = ScriptedReader {
            steps: std::collections::VecDeque::from(vec![
                MockReadStep::Bytes(b"GET /callback?state=valid&idToken=abc".to_vec()),
                MockReadStep::Err(std::io::ErrorKind::WouldBlock),
            ]),
        };
        assert_eq!(
            read_http_headers(&mut r_wouldblock),
            Err(HeaderReadError::TimedOut)
        );

        let resp = format_header_error_response(&HeaderReadError::TimedOut).unwrap();
        assert!(resp.starts_with("HTTP/1.1 408 Request Timeout\r\n"));
        assert!(resp.contains("Connection: close\r\n"));
    }

    #[test]
    fn test_read_http_headers_eof_empty_vs_incomplete() {
        let mut r_empty = ScriptedReader {
            steps: std::collections::VecDeque::from(vec![MockReadStep::Eof]),
        };
        assert_eq!(
            read_http_headers(&mut r_empty),
            Err(HeaderReadError::EmptyConnection)
        );
        assert!(format_header_error_response(&HeaderReadError::EmptyConnection).is_none());

        let mut r_incomplete = ScriptedReader {
            steps: std::collections::VecDeque::from(vec![
                MockReadStep::Bytes(b"GET /callback?state=valid&idToken=abc HTTP/1.1".to_vec()),
                MockReadStep::Eof,
            ]),
        };
        assert_eq!(
            read_http_headers(&mut r_incomplete),
            Err(HeaderReadError::IncompleteHeaders)
        );
        let resp = format_header_error_response(&HeaderReadError::IncompleteHeaders).unwrap();
        assert!(resp.starts_with("HTTP/1.1 400 Bad Request\r\n"));
    }

    #[test]
    fn test_read_http_headers_oversized_uri_prefix_and_id_token_return_414() {
        let state = "0123456789abcdef0123456789abcdef";

        // Oversized >32 KiB prefix before state -> UriTooLong (never 403)
        let prefix_pad = "A".repeat(33_000);
        let req_prefix = format!(
            "GET /callback?pad={}&idToken=tok&state={} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            prefix_pad, state
        );
        let mut r_prefix = ScriptedReader::from_fixed_chunk_size(req_prefix.as_bytes(), 4096);
        assert_eq!(
            read_http_headers(&mut r_prefix),
            Err(HeaderReadError::UriTooLong)
        );

        // Oversized >32 KiB idToken after valid state -> UriTooLong (never 200 OK)
        let big_token = "T".repeat(33_000);
        let req_token = format!(
            "GET /callback?state={}&idToken={} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            state, big_token
        );
        let mut r_token = ScriptedReader::from_fixed_chunk_size(req_token.as_bytes(), 4096);
        assert_eq!(
            read_http_headers(&mut r_token),
            Err(HeaderReadError::UriTooLong)
        );

        let resp = format_header_error_response(&HeaderReadError::UriTooLong).unwrap();
        assert!(resp.starts_with("HTTP/1.1 414 URI Too Long\r\n"));
        assert!(!resp.contains("Access-Control-Allow-Origin"));
    }

    #[test]
    fn test_read_http_headers_exact_32kib_request_line_boundary() {
        // Exact MAX_REQUEST_LINE_BYTES (32,768 bytes before \r\n) with \r and \n split across chunks
        let prefix = b"GET /callback?state=s&idToken=";
        let suffix = b" HTTP/1.1";
        let pad_len = MAX_REQUEST_LINE_BYTES - prefix.len() - suffix.len();
        let mut exact_line = Vec::with_capacity(MAX_REQUEST_LINE_BYTES);
        exact_line.extend_from_slice(prefix);
        exact_line.extend(std::iter::repeat_n(b'X', pad_len));
        exact_line.extend_from_slice(suffix);
        assert_eq!(exact_line.len(), MAX_REQUEST_LINE_BYTES);

        let mut exact_req = exact_line.clone();
        exact_req.extend_from_slice(b"\r\n\r\n");

        // Split right between byte 32,768 (\r) and 32,769 (\n)
        let mut r_exact = ScriptedReader::from_chunks(vec![
            &exact_req[..MAX_REQUEST_LINE_BYTES + 1],
            &exact_req[MAX_REQUEST_LINE_BYTES + 1..],
        ]);
        let parsed = read_http_headers(&mut r_exact).expect("Exact 32 KiB request line should pass");
        assert_eq!(parsed, exact_line);

        // One byte over MAX_REQUEST_LINE_BYTES (32,769 bytes before \r\n) -> UriTooLong
        let mut over_req = Vec::with_capacity(MAX_REQUEST_LINE_BYTES + 5);
        over_req.extend_from_slice(prefix);
        over_req.extend(std::iter::repeat_n(b'X', pad_len + 1));
        over_req.extend_from_slice(suffix);
        over_req.extend_from_slice(b"\r\n\r\n");
        let mut r_over = ScriptedReader::from_fixed_chunk_size(&over_req, 1024);
        assert_eq!(
            read_http_headers(&mut r_over),
            Err(HeaderReadError::UriTooLong)
        );
    }

    #[test]
    fn test_over_16kib_valid_callback_succeeds_untruncated() {
        let state = "0123456789abcdef0123456789abcdef";
        let token_17k = "J".repeat(17 * 1024);
        let req = format!(
            "GET /callback?state={}&idToken={} HTTP/1.1\r\nHost: 127.0.0.1:12345\r\n\r\n",
            state, token_17k
        );
        let mut reader = ScriptedReader::from_fixed_chunk_size(req.as_bytes(), 4096);
        let header_bytes = read_http_headers(&mut reader).expect("17 KiB callback should succeed");
        match handle_loopback_request(&header_bytes, state) {
            LoopbackDecision::AuthSuccess { response, tokens } => {
                assert!(response.starts_with("HTTP/1.1 200 OK\r\n"));
                assert_eq!(tokens.id_token, token_17k);
                assert_eq!(tokens.id_token.len(), 17 * 1024);
            }
            other => panic!("Expected AuthSuccess, got {:?}", other),
        }
    }

    #[test]
    fn test_read_http_headers_exact_64kib_boundary_and_431() {
        let req_line = b"GET /callback?state=abc&idToken=tok HTTP/1.1\r\n";
        let header_prefix = b"X-Pad: ";
        let terminator = b"\r\n\r\n";

        let exact_pad_len =
            MAX_HEADER_BYTES - req_line.len() - header_prefix.len() - terminator.len();
        let mut exact_req = Vec::with_capacity(MAX_HEADER_BYTES);
        exact_req.extend_from_slice(req_line);
        exact_req.extend_from_slice(header_prefix);
        exact_req.extend(std::iter::repeat_n(b'H', exact_pad_len));
        exact_req.extend_from_slice(terminator);
        assert_eq!(exact_req.len(), MAX_HEADER_BYTES);

        let mut r_exact = ScriptedReader::from_fixed_chunk_size(&exact_req, 4096);
        let parsed = read_http_headers(&mut r_exact).expect("Exact 64 KiB headers should pass");
        assert_eq!(parsed.len(), MAX_HEADER_BYTES - 4);

        // One byte over MAX_HEADER_BYTES (65,537 bytes) -> HeadersTooLarge (431)
        let mut over_req = Vec::with_capacity(MAX_HEADER_BYTES + 1);
        over_req.extend_from_slice(req_line);
        over_req.extend_from_slice(header_prefix);
        over_req.extend(std::iter::repeat_n(b'H', exact_pad_len + 1));
        over_req.extend_from_slice(terminator);
        assert_eq!(over_req.len(), MAX_HEADER_BYTES + 1);

        let mut r_over = ScriptedReader::from_fixed_chunk_size(&over_req, 4096);
        assert_eq!(
            read_http_headers(&mut r_over),
            Err(HeaderReadError::HeadersTooLarge)
        );

        let resp = format_header_error_response(&HeaderReadError::HeadersTooLarge).unwrap();
        assert!(resp.starts_with("HTTP/1.1 431 Request Header Fields Too Large\r\n"));
        assert!(!resp.contains("Access-Control-Allow-Origin"));
    }

    #[test]
    fn test_read_http_headers_truncates_trailing_body_and_pipelined_bytes() {
        let req_line = b"GET /callback?state=s1&idToken=real_tok HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        let mut combined = req_line.to_vec();
        combined.extend_from_slice(
            b"GET /callback?state=s1&idToken=smuggled_tok HTTP/1.1\r\n\r\n{\"extra\":true}",
        );

        let mut reader = ScriptedReader::from_chunks(vec![&combined]);
        let headers = read_http_headers(&mut reader).expect("Should stop at first \\r\\n\\r\\n");
        assert_eq!(headers, &req_line[..req_line.len() - 4]);

        match handle_loopback_request(&headers, "s1") {
            LoopbackDecision::AuthSuccess { tokens, .. } => {
                assert_eq!(tokens.id_token, "real_tok");
            }
            other => panic!("Expected AuthSuccess, got {:?}", other),
        }

        // Also test <= 64 KiB header block arriving in same chunk with trailing body pushing total > 64 KiB
        let short_line = b"GET /callback?state=s1&idToken=ok HTTP/1.1\r\nX-Pad: ";
        let pad_len = MAX_HEADER_BYTES - short_line.len() - 4;
        let mut exact_headers_plus_body = Vec::with_capacity(MAX_HEADER_BYTES + 128);
        exact_headers_plus_body.extend_from_slice(short_line);
        exact_headers_plus_body.extend(std::iter::repeat_n(b'P', pad_len));
        exact_headers_plus_body.extend_from_slice(b"\r\n\r\nTRAILING_BODY_BYTES");

        let mut r_body = ScriptedReader::from_chunks(vec![&exact_headers_plus_body]);
        let parsed = read_http_headers(&mut r_body)
            .expect("Exact 64 KiB headers with trailing body should succeed");
        assert_eq!(parsed.len(), MAX_HEADER_BYTES - 4);
    }

    #[test]
    fn test_handle_loopback_request_routing_and_malformed_lines() {
        let state = "expected_state_1234";

        match handle_loopback_request(b"OPTIONS /callback HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => {
                assert!(response.starts_with("HTTP/1.1 204 No Content\r\n"));
            }
            other => panic!("Expected 204, got {:?}", other),
        }

        match handle_loopback_request(b"GET /favicon.ico HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => {
                assert!(response.starts_with("HTTP/1.1 404 Not Found\r\n"));
            }
            other => panic!("Expected 404, got {:?}", other),
        }

        match handle_loopback_request(b"GET /wrong HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => {
                assert!(response.starts_with("HTTP/1.1 400 Bad Request\r\n"));
            }
            other => panic!("Expected 400, got {:?}", other),
        }

        match handle_loopback_request(b"GET /callback?state=wrong&idToken=tok HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => {
                assert!(response.starts_with("HTTP/1.1 403 Forbidden\r\n"));
            }
            other => panic!("Expected 403, got {:?}", other),
        }

        match handle_loopback_request(b"GET /callback?state=expected_state_1234 HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => {
                assert!(response.starts_with("HTTP/1.1 400 Bad Request\r\n"));
            }
            other => panic!("Expected 400 missing token, got {:?}", other),
        }

        match handle_loopback_request(
            b"GET /callback?state=expected_state_1234&error=access_denied HTTP/1.1",
            state,
        ) {
            LoopbackDecision::AuthError {
                response,
                error_message,
            } => {
                assert!(response.starts_with("HTTP/1.1 400 Bad Request\r\n"));
                assert!(error_message.contains("access_denied"));
            }
            other => panic!("Expected AuthError, got {:?}", other),
        }

        // Bare \n or invalid UTF-8 in request line -> 400
        match handle_loopback_request(b"GET /callback?state=expected_state_1234\nHost: x", state) {
            LoopbackDecision::RespondAndContinue { response } => {
                assert!(response.starts_with("HTTP/1.1 400 Bad Request\r\n"));
            }
            other => panic!("Expected 400 for bare LF, got {:?}", other),
        }
        match handle_loopback_request(b"GET /\xff\xfe HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => {
                assert!(response.starts_with("HTTP/1.1 400 Bad Request\r\n"));
            }
            other => panic!("Expected 400 for invalid UTF-8, got {:?}", other),
        }
    }

    #[test]
    fn test_live_loopback_414_and_431_no_reset_and_listener_stays_alive() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
        let port = listener.local_addr().unwrap().port();
        let expected_state = "live_loopback_state_0123456789ab".to_string();

        let server_state = expected_state.clone();
        let server_thread = std::thread::spawn(move || {
            let mut results = Vec::new();
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().expect("accept failed");
                stream
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                stream
                    .set_write_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let res = process_loopback_connection(&mut stream, &server_state);
                results.push(res);
            }
            results
        });

        // 1) Oversized >32 KiB idToken after valid state -> 414 URI Too Long (no reset)
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let oversized_token = "T".repeat(35_000);
            let req = format!(
                "GET /callback?state={}&idToken={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                expected_state, oversized_token, port
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();

            let mut resp = String::new();
            client
                .read_to_string(&mut resp)
                .expect("Client should read 414 cleanly without ConnectionReset");
            assert!(
                resp.starts_with("HTTP/1.1 414 URI Too Long\r\n"),
                "Unexpected response: {}",
                &resp[..resp.len().min(120)]
            );
            assert!(!resp.contains("Access-Control-Allow-Origin"));
        }

        // 2) Valid request line + >64 KiB headers -> 431 Request Header Fields Too Large (no reset)
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let big_header = "H".repeat(70_000);
            let req = format!(
                "GET /callback?state={}&idToken=short HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Pad: {}\r\n\r\n",
                expected_state, port, big_header
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();

            let mut resp = String::new();
            client
                .read_to_string(&mut resp)
                .expect("Client should read 431 cleanly without ConnectionReset");
            assert!(
                resp.starts_with("HTTP/1.1 431 Request Header Fields Too Large\r\n"),
                "Unexpected response: {}",
                &resp[..resp.len().min(120)]
            );
            assert!(!resp.contains("Access-Control-Allow-Origin"));
        }

        // 3) Listener stayed alive -> valid 17 KiB callback succeeds untruncated with 200 OK
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let token_17k = "V".repeat(17 * 1024);
            let req = format!(
                "GET /callback?state={}&idToken={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                expected_state, token_17k, port
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();

            let mut resp = String::new();
            client
                .read_to_string(&mut resp)
                .expect("Client should read 200 OK cleanly");
            assert!(resp.starts_with("HTTP/1.1 200 OK\r\n"));
        }

        let results = server_thread.join().expect("server thread panicked");
        assert!(results[0].is_none(), "414 must not terminate listener");
        assert!(results[1].is_none(), "431 must not terminate listener");
        match &results[2] {
            Some(Ok(tokens)) => {
                assert_eq!(tokens.id_token.len(), 17 * 1024);
                assert!(tokens.id_token.bytes().all(|b| b == b'V'));
            }
            other => panic!("Expected Some(Ok(tokens)), got {:?}", other),
        }
    }

    #[test]
    fn test_live_loopback_incomplete_eof_and_timeout_never_return_200() {
        use std::io::{Read, Write};
        use std::net::{Shutdown, TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
        let port = listener.local_addr().unwrap().port();
        let expected_state = "live_loopback_eof_timeout_state1".to_string();

        let server_state = expected_state.clone();
        let server_thread = std::thread::spawn(move || {
            let mut results = Vec::new();
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().expect("accept failed");
                stream
                    .set_read_timeout(Some(std::time::Duration::from_millis(120)))
                    .unwrap();
                stream
                    .set_write_timeout(Some(std::time::Duration::from_secs(2)))
                    .unwrap();
                results.push(process_loopback_connection(&mut stream, &server_state));
            }
            results
        });

        // 1) Incomplete EOF (valid state + idToken, NO \r\n\r\n) -> 400 Bad Request, never 200 OK
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let req = format!(
                "GET /callback?state={}&idToken=partial_no_crlf HTTP/1.1",
                expected_state
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();
            client.shutdown(Shutdown::Write).unwrap();

            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 400 Bad Request\r\n"));
        }

        // 2) Timeout before \r\n\r\n -> 408 Request Timeout, never 200 OK
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let req = format!(
                "GET /callback?state={}&idToken=stalled_no_crlf HTTP/1.1\r\n",
                expected_state
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();

            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 408 Request Timeout\r\n"));
        }

        // 3) Valid request succeeds -> 200 OK
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let req = format!(
                "GET /callback?state={}&idToken=good_tok HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                expected_state, port
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();

            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 200 OK\r\n"));
        }

        let results = server_thread.join().expect("server thread panicked");
        assert!(results[0].is_none());
        assert!(results[1].is_none());
        match &results[2] {
            Some(Ok(tokens)) => assert_eq!(tokens.id_token, "good_tok"),
            other => panic!("Expected Some(Ok(tokens)), got {:?}", other),
        }
    }

    #[test]
    fn test_read_http_headers_total_deadline_stops_trickle_reads() {
        // Each read sleeps 60ms (< 150ms deadline), but cumulative trickle exceeds 150ms.
        let mut trickle = ScriptedReader {
            steps: std::collections::VecDeque::from(vec![
                MockReadStep::Delay(std::time::Duration::from_millis(60)),
                MockReadStep::Bytes(b"G".to_vec()),
                MockReadStep::Delay(std::time::Duration::from_millis(60)),
                MockReadStep::Bytes(b"E".to_vec()),
                MockReadStep::Delay(std::time::Duration::from_millis(60)),
                MockReadStep::Bytes(b"T".to_vec()),
                MockReadStep::Delay(std::time::Duration::from_millis(60)),
                MockReadStep::Bytes(
                    b" /callback?state=s&idToken=tok HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".to_vec(),
                ),
            ]),
        };

        let start = std::time::Instant::now();
        let res = read_http_headers_with_deadline(
            &mut trickle,
            std::time::Duration::from_millis(150),
            |_, _| {},
        );
        let elapsed = start.elapsed();

        assert_eq!(res, Err(HeaderReadError::TimedOut));
        assert!(
            !trickle.steps.is_empty(),
            "Reader should stop at total deadline without draining remaining trickle chunks"
        );
        assert!(
            elapsed < std::time::Duration::from_millis(350),
            "Trickle reader took too long: {:?}",
            elapsed
        );

        // If the final \r\n\r\n bytes arrive on the read that crosses deadline, it must still be accepted.
        let mut boundary_ok = ScriptedReader {
            steps: std::collections::VecDeque::from(vec![
                MockReadStep::Delay(std::time::Duration::from_millis(70)),
                MockReadStep::Bytes(b"GET /callback?state=s&idToken=ok HTTP/1.1\r\n\r\n".to_vec()),
            ]),
        };
        let parsed = read_http_headers_with_deadline(
            &mut boundary_ok,
            std::time::Duration::from_millis(50),
            |_, _| {},
        )
        .expect("Complete header arriving just as deadline expires must be accepted");
        assert_eq!(parsed, b"GET /callback?state=s&idToken=ok HTTP/1.1");

        // Zero deadline fails immediately before issuing any read.
        let mut unread = ScriptedReader::from_chunks(vec![
            b"GET /callback?state=s&idToken=ok HTTP/1.1\r\n\r\n",
        ]);
        assert_eq!(
            read_http_headers_with_deadline(&mut unread, std::time::Duration::ZERO, |_, _| {}),
            Err(HeaderReadError::TimedOut)
        );
        assert_eq!(unread.steps.len(), 1);
    }

    #[test]
    fn test_live_loopback_trickle_client_hits_total_deadline_408() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
        let port = listener.local_addr().unwrap().port();
        let expected_state = "trickle_deadline_state_012345678".to_string();

        let server_state = expected_state.clone();
        let server_thread = std::thread::spawn(move || {
            run_loopback_auth_server(
                listener,
                &server_state,
                std::time::Duration::from_secs(3),
                std::time::Duration::from_millis(250),
                8,
            )
        });

        // Client trickles 1 byte every 90ms (each interval < 250ms, total > 250ms)
        let trickle_start = std::time::Instant::now();
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            client
                .set_read_timeout(Some(std::time::Duration::from_millis(90)))
                .unwrap();
            let payload = b"GET /callback?state=trickle HTTP/1.1\r\n";
            let mut resp = Vec::new();
            let mut buf = [0u8; 512];
            for byte in payload.iter().take(8) {
                if client.write_all(&[*byte]).is_err() || client.flush().is_err() {
                    break;
                }
                match client.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        resp.extend_from_slice(&buf[..n]);
                        break;
                    }
                    Err(ref e)
                        if e.kind() == std::io::ErrorKind::TimedOut
                            || e.kind() == std::io::ErrorKind::WouldBlock => {}
                    Err(e) => panic!("Unexpected trickle read error: {:?}", e),
                }
            }
            let _ = client.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            let _ = client.read_to_end(&mut resp);
            let resp_str = String::from_utf8_lossy(&resp);
            assert!(
                resp_str.starts_with("HTTP/1.1 408 Request Timeout\r\n"),
                "Expected 408 Request Timeout, got: {:?}",
                &resp_str[..resp_str.len().min(120)]
            );
        }
        let trickle_elapsed = trickle_start.elapsed();
        assert!(
            trickle_elapsed < std::time::Duration::from_millis(600),
            "Trickle client held socket past total header deadline: {:?}",
            trickle_elapsed
        );

        // Listener remains alive and accepts a subsequent valid callback
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let req = format!(
                "GET /callback?state={}&idToken=after_trickle_ok HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                expected_state, port
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();

            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 200 OK\r\n"));
        }

        let tokens = server_thread
            .join()
            .expect("server panicked")
            .expect("server should succeed after trickle 408");
        assert_eq!(tokens.id_token, "after_trickle_ok");
    }

    #[test]
    fn test_live_loopback_slowloris_burst_does_not_block_valid_callback() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{Arc, Barrier};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
        let port = listener.local_addr().unwrap().port();
        let expected_state = "burst_slowloris_state_0123456789".to_string();

        let server_state = expected_state.clone();
        let server_thread = std::thread::spawn(move || {
            run_loopback_auth_server(
                listener,
                &server_state,
                std::time::Duration::from_secs(5),
                std::time::Duration::from_millis(1500),
                MAX_LOOPBACK_WORKERS,
            )
        });

        // 1) Launch a stalled Slowloris client holding its connection open past 1.5s
        let stop_slowloris = Arc::new(AtomicBool::new(false));
        let stop_slowloris_clone = Arc::clone(&stop_slowloris);
        let slowloris_thread = std::thread::spawn(move || {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let _ = client.write_all(b"GET /callback?state=stalled HTTP/1.1\r\n");
            let _ = client.flush();
            while !stop_slowloris_clone.load(Ordering::Acquire) {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        });

        std::thread::sleep(std::time::Duration::from_millis(40));

        // 2) Fire 19 parallel non-terminal requests concurrently alongside the stalled Slowloris worker
        let noise_count = 19usize;
        let barrier = Arc::new(Barrier::new(noise_count));
        let mut noise_handles = Vec::with_capacity(noise_count);

        for i in 0..noise_count {
            let b = Arc::clone(&barrier);
            noise_handles.push(std::thread::spawn(move || {
                b.wait();
                let mut client = TcpStream::connect(format!("127.0.0.1:{}", port))
                    .expect("Noise client connect failed");
                let _ = client.set_read_timeout(Some(std::time::Duration::from_secs(2)));
                let (req, expected_prefix) = match i % 4 {
                    0 => (
                        format!("GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", port),
                        "HTTP/1.1 404 Not Found\r\n",
                    ),
                    1 => (
                        format!(
                            "OPTIONS /callback HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                            port
                        ),
                        "HTTP/1.1 204 No Content\r\n",
                    ),
                    2 => (
                        format!(
                            "GET /callback?state=wrong_{}&idToken=bad HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                            i, port
                        ),
                        "HTTP/1.1 403 Forbidden\r\n",
                    ),
                    _ => (
                        format!("GET /wrong_{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", i, port),
                        "HTTP/1.1 400 Bad Request\r\n",
                    ),
                };
                client.write_all(req.as_bytes()).unwrap();
                client.flush().unwrap();

                let mut resp = String::new();
                client
                    .read_to_string(&mut resp)
                    .expect("Parallel client should receive response without ConnectionReset");
                assert!(
                    resp.starts_with(expected_prefix),
                    "Unexpected status for noise {}: {:?}",
                    i,
                    &resp[..resp.len().min(80)]
                );
            }));
        }

        // Wait briefly so all 19 parallel noise connections enter accept/workers while Slowloris still has >1.3s left
        std::thread::sleep(std::time::Duration::from_millis(40));

        // 3) Valid callback must complete promptly with zero head-of-line blocking
        let valid_start = std::time::Instant::now();
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let req = format!(
                "GET /callback?state={}&idToken=valid_parallel_tok HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                expected_state, port
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();

            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 200 OK\r\n"));
        }

        let tokens = server_thread
            .join()
            .expect("server panicked")
            .expect("valid parallel callback should succeed");
        let valid_elapsed = valid_start.elapsed();
        assert_eq!(tokens.id_token, "valid_parallel_tok");
        assert!(
            valid_elapsed < std::time::Duration::from_millis(400),
            "Valid callback stalled behind Slowloris worker: {:?}",
            valid_elapsed
        );

        for handle in noise_handles {
            handle.join().expect("Parallel noise client failed");
        }
        stop_slowloris.store(true, Ordering::Release);
        let _ = slowloris_thread.join();
    }

    #[test]
    fn test_live_loopback_worker_cap_returns_503_and_recovers() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
        let port = listener.local_addr().unwrap().port();
        let expected_state = "worker_cap_503_state_01234567890".to_string();

        let server_state = expected_state.clone();
        let server_thread = std::thread::spawn(move || {
            run_loopback_auth_server(
                listener,
                &server_state,
                std::time::Duration::from_secs(5),
                std::time::Duration::from_millis(300),
                2,
            )
        });

        // Saturate max_workers = 2 with two stalled Slowloris clients
        let mut stalled_handles = Vec::new();
        for _ in 0..2 {
            stalled_handles.push(std::thread::spawn(move || {
                let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
                let _ = client.set_read_timeout(Some(std::time::Duration::from_secs(2)));
                client
                    .write_all(b"GET /callback?state=stalled HTTP/1.1\r\n")
                    .unwrap();
                client.flush().unwrap();
                let mut resp = String::new();
                client.read_to_string(&mut resp).unwrap();
                resp
            }));
        }

        // Wait until both Slowloris connections are accepted into the 2 worker slots
        std::thread::sleep(std::time::Duration::from_millis(60));

        // 3rd connection arrives while saturated -> immediate 503 Service Unavailable
        {
            let mut overflow_client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let _ = overflow_client.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            let req = format!(
                "GET /callback?state={}&idToken=overflow_rejected HTTP/1.1\r\n\r\n",
                expected_state
            );
            overflow_client.write_all(req.as_bytes()).unwrap();
            overflow_client.flush().unwrap();

            let mut resp = String::new();
            overflow_client
                .read_to_string(&mut resp)
                .expect("503 response should be readable without ConnectionReset");
            assert!(
                resp.starts_with("HTTP/1.1 503 Service Unavailable\r\n"),
                "Expected 503 Service Unavailable, got: {:?}",
                &resp[..resp.len().min(120)]
            );
        }

        // Wait for the 2 stalled Slowloris workers to hit 408 and release their RAII slots
        for handle in stalled_handles {
            let resp = handle.join().expect("stalled client thread failed");
            assert!(
                resp.starts_with("HTTP/1.1 408 Request Timeout\r\n"),
                "Expected 408 on stalled worker, got: {:?}",
                &resp[..resp.len().min(120)]
            );
        }
        std::thread::sleep(std::time::Duration::from_millis(30));

        // Now worker slots are free again -> valid callback succeeds with 200 OK
        {
            let mut valid_client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let req = format!(
                "GET /callback?state={}&idToken=recovered_after_503 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                expected_state, port
            );
            valid_client.write_all(req.as_bytes()).unwrap();
            valid_client.flush().unwrap();

            let mut resp = String::new();
            valid_client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 200 OK\r\n"));
        }

        let tokens = server_thread
            .join()
            .expect("server panicked")
            .expect("server should recover after 503 saturation");
        assert_eq!(tokens.id_token, "recovered_after_503");
    }

    #[test]
    fn test_live_loopback_accept_timeout_exits_cleanly_with_stalled_worker() {
        use std::io::Write;
        use std::net::{TcpListener, TcpStream};
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
        let port = listener.local_addr().unwrap().port();
        let expected_state = "accept_timeout_clean_exit_state1".to_string();

        let start = std::time::Instant::now();
        let server_state = expected_state.clone();
        let server_thread = std::thread::spawn(move || {
            run_loopback_auth_server(
                listener,
                &server_state,
                std::time::Duration::from_millis(220),
                std::time::Duration::from_secs(3),
                8,
            )
        });

        // Hold one worker stalled with a 3s header deadline while accept_timeout is 220ms
        let stop_slowloris = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop_slowloris);
        let slowloris_thread = std::thread::spawn(move || {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let _ = client.write_all(b"GET /callback?state=stalled HTTP/1.1\r\n");
            let _ = client.flush();
            while !stop_clone.load(Ordering::Acquire) {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        });

        let server_res = server_thread.join().expect("server panicked");
        let elapsed = start.elapsed();

        assert!(
            server_res.is_err(),
            "Expected timeout Err, got: {:?}",
            server_res
        );
        assert!(
            elapsed < std::time::Duration::from_millis(800),
            "Coordinator blocked on stalled Slowloris worker during accept_timeout exit: {:?}",
            elapsed
        );

        // Listener socket must be closed after run_loopback_auth_server returns
        assert!(
            TcpStream::connect(format!("127.0.0.1:{}", port)).is_err(),
            "Listening port should be closed once accept_timeout expires"
        );

        stop_slowloris.store(true, Ordering::Release);
        let _ = slowloris_thread.join();
    }

    fn sha256_base64_for_test(input: &[u8]) -> String {
        const K: [u32; 64] = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
            0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
            0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
            0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
            0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
            0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
            0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
            0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
            0xc67178f2,
        ];
        let mut h: [u32; 8] = [
            0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
            0x5be0cd19,
        ];
        let bit_len = (input.len() as u64) * 8;
        let mut msg = input.to_vec();
        msg.push(0x80);
        while (msg.len() % 64) != 56 {
            msg.push(0);
        }
        msg.extend_from_slice(&bit_len.to_be_bytes());

        for block in msg.chunks_exact(64) {
            let mut w = [0u32; 64];
            for (i, chunk) in block.chunks_exact(4).enumerate() {
                w[i] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            }
            for i in 16..64 {
                let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
                let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
                w[i] = w[i - 16]
                    .wrapping_add(s0)
                    .wrapping_add(w[i - 7])
                    .wrapping_add(s1);
            }
            let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
            for i in 0..64 {
                let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
                let ch = (e & f) ^ ((!e) & g);
                let temp1 = hh
                    .wrapping_add(s1)
                    .wrapping_add(ch)
                    .wrapping_add(K[i])
                    .wrapping_add(w[i]);
                let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
                let maj = (a & b) ^ (a & c) ^ (b & c);
                let temp2 = s0.wrapping_add(maj);

                hh = g;
                g = f;
                f = e;
                e = d.wrapping_add(temp1);
                d = c;
                c = b;
                b = a;
                a = temp1.wrapping_add(temp2);
            }
            h[0] = h[0].wrapping_add(a);
            h[1] = h[1].wrapping_add(b);
            h[2] = h[2].wrapping_add(c);
            h[3] = h[3].wrapping_add(d);
            h[4] = h[4].wrapping_add(e);
            h[5] = h[5].wrapping_add(f);
            h[6] = h[6].wrapping_add(g);
            h[7] = h[7].wrapping_add(hh);
        }

        let mut digest = [0u8; 32];
        for (i, word) in h.iter().enumerate() {
            digest[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }

        const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut encoded = String::with_capacity(44);
        for chunk in digest.chunks(3) {
            let b0 = chunk[0] as usize;
            let b1 = *chunk.get(1).unwrap_or(&0) as usize;
            let b2 = *chunk.get(2).unwrap_or(&0) as usize;
            let n = (b0 << 16) | (b1 << 8) | b2;
            encoded.push(B64[(n >> 18) & 0x3f] as char);
            encoded.push(B64[(n >> 12) & 0x3f] as char);
            if chunk.len() > 1 {
                encoded.push(B64[(n >> 6) & 0x3f] as char);
            } else {
                encoded.push('=');
            }
            if chunk.len() > 2 {
                encoded.push(B64[n & 0x3f] as char);
            } else {
                encoded.push('=');
            }
        }
        encoded
    }

    fn split_http_response(resp: &str) -> (&str, &str) {
        resp.split_once("\r\n\r\n")
            .expect("HTTP response should contain header/body separator")
    }

    fn assert_content_length_matches_body(resp: &str) {
        let (headers, body) = split_http_response(resp);
        let content_length_line = headers
            .lines()
            .find(|line| line.starts_with("Content-Length: "))
            .expect("Response should include Content-Length header");
        let declared_len: usize = content_length_line
            .trim_start_matches("Content-Length: ")
            .trim()
            .parse()
            .expect("Content-Length should be an integer");
        assert_eq!(
            declared_len,
            body.as_bytes().len(),
            "Content-Length ({}) must match body byte length ({})",
            declared_len,
            body.as_bytes().len()
        );
    }

    #[test]
    fn test_html_escape() {
        assert_eq!(html_escape(""), "");
        assert_eq!(html_escape("access_denied"), "access_denied");
        assert_eq!(
            html_escape("&<>\"'"),
            "&amp;&lt;&gt;&quot;&#x27;"
        );
        // Single-pass: must not double-escape entities emitted during escaping, while escaping literal '&'
        assert_eq!(
            html_escape("&lt;script&gt;"),
            "&amp;lt;script&amp;gt;"
        );
        assert_eq!(
            html_escape("<script>alert(\"xss\" & '1')</script>"),
            "&lt;script&gt;alert(&quot;xss&quot; &amp; &#x27;1&#x27;)&lt;/script&gt;"
        );
        assert_eq!(
            html_escape("émoji 🔒 & <tag>"),
            "émoji 🔒 &amp; &lt;tag&gt;"
        );
    }

    #[test]
    fn test_sanitize_error_text() {
        assert_eq!(
            sanitize_error_text("", 256),
            "Authorization failed or was cancelled."
        );
        assert_eq!(
            sanitize_error_text("   \r\n\t\x00\x1b\u{0085}  ", 256),
            "Authorization failed or was cancelled."
        );
        assert_eq!(
            sanitize_error_text("\r\n  access_denied\x00line2\t ", 256),
            "access_denied line2"
        );

        let long_ascii = "E".repeat(300);
        let sanitized_long = sanitize_error_text(&long_ascii, 256);
        assert_eq!(sanitized_long.chars().count(), 259);
        assert!(sanitized_long.ends_with("..."));
        assert!(sanitized_long.starts_with(&"E".repeat(256)));

        // Multi-byte UTF-8 truncation must split cleanly on char boundaries
        let utf8 = "é🔒é🔒é🔒";
        let sanitized_utf8 = sanitize_error_text(utf8, 4);
        assert_eq!(sanitized_utf8, "é🔒é🔒...");
    }

    #[test]
    fn test_handle_loopback_request_param_error_xss_escaping_and_headers() {
        let state = "expected_xss_state_0123456789abcd";

        // 1) Reflected <script>alert(1)</script>
        let req_script = format!(
            "GET /callback?state={}&error=%3Cscript%3Ealert(1)%3C%2Fscript%3E HTTP/1.1",
            state
        );
        match handle_loopback_request(req_script.as_bytes(), state) {
            LoopbackDecision::AuthError {
                response,
                error_message,
            } => {
                assert!(response.starts_with("HTTP/1.1 400 Bad Request\r\n"));
                assert_content_length_matches_body(&response);
                let (headers, body) = split_http_response(&response);
                assert!(headers.contains("Content-Type: text/html; charset=utf-8\r\n"));
                assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
                assert!(headers.contains(&format!("Content-Security-Policy: {}\r\n", ERROR_HTML_CSP)));
                assert!(headers.contains("script-src 'none'"));
                assert!(body.contains("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>"));
                assert!(!body.contains("<script"));
                assert!(!body.contains("</script>"));
                // Plain text error_message for React JSX text rendering (not HTML-escaped)
                assert_eq!(
                    error_message,
                    "Browser authentication error: <script>alert(1)</script>"
                );
            }
            other => panic!("Expected AuthError for <script> payload, got {:?}", other),
        }

        // 2) Reflected <img src=x onerror=alert(1)>
        let req_img = format!(
            "GET /callback?state={}&error=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E HTTP/1.1",
            state
        );
        match handle_loopback_request(req_img.as_bytes(), state) {
            LoopbackDecision::AuthError {
                response,
                error_message,
            } => {
                assert_content_length_matches_body(&response);
                let (_, body) = split_http_response(&response);
                assert!(body.contains("<p>&lt;img src=x onerror=alert(1)&gt;</p>"));
                assert!(!body.contains("<img"));
                assert_eq!(
                    error_message,
                    "Browser authentication error: <img src=x onerror=alert(1)>"
                );
            }
            other => panic!("Expected AuthError for <img> payload, got {:?}", other),
        }

        // 3) Quotes, ampersand, angle brackets payload
        let req_quotes = format!(
            "GET /callback?state={}&error=%22%20onmouseover%3D%22alert(1)%27%26%3C%3E HTTP/1.1",
            state
        );
        match handle_loopback_request(req_quotes.as_bytes(), state) {
            LoopbackDecision::AuthError {
                response,
                error_message,
            } => {
                assert_content_length_matches_body(&response);
                let (_, body) = split_http_response(&response);
                assert!(body.contains("<p>&quot; onmouseover=&quot;alert(1)&#x27;&amp;&lt;&gt;</p>"));
                assert_eq!(
                    error_message,
                    "Browser authentication error: \" onmouseover=\"alert(1)'&<>"
                );
            }
            other => panic!("Expected AuthError for quotes payload, got {:?}", other),
        }

        // 4) Empty / control-only error falls back cleanly
        let req_empty = format!(
            "GET /callback?state={}&error=%0D%0A%00 HTTP/1.1",
            state
        );
        match handle_loopback_request(req_empty.as_bytes(), state) {
            LoopbackDecision::AuthError {
                response,
                error_message,
            } => {
                assert_content_length_matches_body(&response);
                let (_, body) = split_http_response(&response);
                assert!(body.contains("<p>Authorization failed or was cancelled.</p>"));
                assert_eq!(
                    error_message,
                    "Browser authentication error: Authorization failed or was cancelled."
                );
            }
            other => panic!("Expected AuthError for empty/control error, got {:?}", other),
        }

        // 5) Invalid state + XSS payload -> 403 Forbidden (never terminates server, never reflects payload)
        let req_bad_state = "GET /callback?state=wrong_state&error=%3Cscript%3Ealert(1)%3C%2Fscript%3E HTTP/1.1";
        match handle_loopback_request(req_bad_state.as_bytes(), state) {
            LoopbackDecision::RespondAndContinue { response } => {
                assert!(response.starts_with("HTTP/1.1 403 Forbidden\r\n"));
                assert_content_length_matches_body(&response);
                let (headers, body) = split_http_response(&response);
                assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
                assert!(headers.contains(&format!("Content-Security-Policy: {}\r\n", ERROR_HTML_CSP)));
                assert!(!body.contains("<script"));
                assert!(!body.contains("&lt;script&gt;"));
            }
            other => panic!("Expected RespondAndContinue 403, got {:?}", other),
        }
    }

    #[test]
    fn test_all_html_responses_have_security_headers_and_200_csp_hash_matches() {
        let state = "all_html_headers_state_0123456789";

        // 414 & 431 (must NOT include Access-Control-Allow-Origin)
        for err in [HeaderReadError::UriTooLong, HeaderReadError::HeadersTooLarge] {
            let resp = format_header_error_response(&err).unwrap();
            assert_content_length_matches_body(&resp);
            let (headers, body) = split_http_response(&resp);
            assert!(headers.contains("Content-Type: text/html; charset=utf-8\r\n"));
            assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
            assert!(headers.contains(&format!("Content-Security-Policy: {}\r\n", ERROR_HTML_CSP)));
            assert!(!headers.contains("Access-Control-Allow-Origin"));
            assert!(!body.contains("<script"));
        }

        // 403 & 400 missing token
        let r403 = match handle_loopback_request(b"GET /callback?state=bad HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => response,
            other => panic!("Expected 403, got {:?}", other),
        };
        let r400_missing = match handle_loopback_request(
            format!("GET /callback?state={} HTTP/1.1", state).as_bytes(),
            state,
        ) {
            LoopbackDecision::RespondAndContinue { response } => response,
            other => panic!("Expected 400 missing token, got {:?}", other),
        };
        for resp in [r403, r400_missing] {
            assert_content_length_matches_body(&resp);
            let (headers, body) = split_http_response(&resp);
            assert!(headers.contains("Content-Type: text/html; charset=utf-8\r\n"));
            assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
            assert!(headers.contains(&format!("Content-Security-Policy: {}\r\n", ERROR_HTML_CSP)));
            assert!(!body.contains("<script"));
        }

        // 200 OK success HTML: verify nosniff, CSP, single-line script, and exact SHA-256 hash match
        let r200 = match handle_loopback_request(
            format!("GET /callback?state={}&idToken=tok_ok HTTP/1.1", state).as_bytes(),
            state,
        ) {
            LoopbackDecision::AuthSuccess { response, .. } => response,
            other => panic!("Expected 200 OK, got {:?}", other),
        };
        assert_content_length_matches_body(&r200);
        let (headers, body) = split_http_response(&r200);
        assert!(headers.contains("Content-Type: text/html; charset=utf-8\r\n"));
        assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
        assert!(headers.contains(&format!("Content-Security-Policy: {}\r\n", SUCCESS_HTML_CSP)));

        let (_, after_open) = body
            .split_once("<script>")
            .expect("200 OK HTML must contain <script>");
        let (script_inner, _) = after_open
            .split_once("</script>")
            .expect("200 OK HTML must contain </script>");
        assert!(!script_inner.contains('\r') && !script_inner.contains('\n'));
        let computed_b64 = sha256_base64_for_test(script_inner.as_bytes());
        assert!(
            SUCCESS_HTML_CSP.contains(&format!("'sha256-{}'", computed_b64)),
            "200 OK CSP sha256 must match exact inline <script> bytes; computed: {}",
            computed_b64
        );
    }

    #[test]
    fn test_live_loopback_param_error_xss_probes_and_403_resilience() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};

        // Run 1: Invalid state + XSS -> 403 (server stays alive), then valid state + <script> XSS -> 400
        {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
            let port = listener.local_addr().unwrap().port();
            let expected_state = "live_xss_probe_state_0123456789a".to_string();

            let server_state = expected_state.clone();
            let server_thread = std::thread::spawn(move || {
                run_loopback_auth_server(
                    listener,
                    &server_state,
                    std::time::Duration::from_secs(3),
                    std::time::Duration::from_secs(2),
                    8,
                )
            });

            // Probe 1: wrong state + XSS payload -> 403 Forbidden, does not kill server
            {
                let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
                let req = format!(
                    "GET /callback?state=invalid_state&error=%3Cscript%3Ealert(1)%3C%2Fscript%3E HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                    port
                );
                client.write_all(req.as_bytes()).unwrap();
                client.flush().unwrap();

                let mut resp = String::new();
                client.read_to_string(&mut resp).unwrap();
                assert!(resp.starts_with("HTTP/1.1 403 Forbidden\r\n"));
                assert_content_length_matches_body(&resp);
                let (headers, body) = split_http_response(&resp);
                assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
                assert!(headers.contains("script-src 'none'"));
                assert!(!body.contains("<script"));
            }

            // Probe 2: valid state + <script>alert(1)</script> -> 400 Bad Request, escaped HTML
            {
                let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
                let req = format!(
                    "GET /callback?state={}&error=%3Cscript%3Ealert(1)%3C%2Fscript%3E HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                    expected_state, port
                );
                client.write_all(req.as_bytes()).unwrap();
                client.flush().unwrap();

                let mut resp = String::new();
                client.read_to_string(&mut resp).unwrap();
                assert!(resp.starts_with("HTTP/1.1 400 Bad Request\r\n"));
                assert_content_length_matches_body(&resp);
                let (headers, body) = split_http_response(&resp);
                assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
                assert!(headers.contains(&format!("Content-Security-Policy: {}\r\n", ERROR_HTML_CSP)));
                assert!(body.contains("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>"));
                assert!(!body.contains("<script"));
            }

            let server_res = server_thread.join().expect("server panicked");
            assert_eq!(
                server_res.unwrap_err(),
                "Browser authentication error: <script>alert(1)</script>"
            );
        }

        // Run 2: valid state + quotes/ampersand/<img onerror=...> payload over live TCP
        {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
            let port = listener.local_addr().unwrap().port();
            let expected_state = "live_xss_probe_state_bcdef012345".to_string();

            let server_state = expected_state.clone();
            let server_thread = std::thread::spawn(move || {
                run_loopback_auth_server(
                    listener,
                    &server_state,
                    std::time::Duration::from_secs(3),
                    std::time::Duration::from_secs(2),
                    8,
                )
            });

            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let req = format!(
                "GET /callback?state={}&error=%22%27%26%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                expected_state, port
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();

            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 400 Bad Request\r\n"));
            assert_content_length_matches_body(&resp);
            let (headers, body) = split_http_response(&resp);
            assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
            assert!(headers.contains(&format!("Content-Security-Policy: {}\r\n", ERROR_HTML_CSP)));
            assert!(body.contains("<p>&quot;&#x27;&amp;&lt;img src=x onerror=alert(1)&gt;</p>"));
            assert!(!body.contains("<img"));

            let server_res = server_thread.join().expect("server panicked");
            assert_eq!(
                server_res.unwrap_err(),
                "Browser authentication error: \"'&<img src=x onerror=alert(1)>"
            );
        }
    }

    fn assert_common_security_headers(
        resp: &str,
        expected_csp: &str,
        expect_content_length: Option<usize>,
        expected_allow: Option<&str>,
    ) {
        assert!(
            !resp.to_ascii_lowercase().contains("access-control-"),
            "Response must not contain any Access-Control-* header: {}",
            resp
        );
        let (headers, body) = split_http_response(resp);
        assert!(
            headers.contains("X-Content-Type-Options: nosniff\r\n"),
            "Missing X-Content-Type-Options: nosniff in:\n{}",
            headers
        );
        assert!(
            headers.contains("Cache-Control: no-store\r\n"),
            "Missing Cache-Control: no-store in:\n{}",
            headers
        );
        assert!(
            headers.contains("X-Frame-Options: DENY\r\n"),
            "Missing X-Frame-Options: DENY in:\n{}",
            headers
        );
        assert!(
            headers.contains(&format!("Content-Security-Policy: {}\r\n", expected_csp)),
            "Missing expected CSP ({}) in:\n{}",
            expected_csp,
            headers
        );
        assert!(
            headers.contains("Connection: close") || headers.ends_with("Connection: close"),
            "Missing Connection: close in:\n{}",
            headers
        );
        match expect_content_length {
            Some(expected_len) => {
                assert_content_length_matches_body(resp);
                assert_eq!(body.len(), expected_len);
            }
            None => {
                assert!(
                    !headers.contains("Content-Length:"),
                    "204 No Content must omit Content-Length:\n{}",
                    headers
                );
                assert!(body.is_empty(), "204 No Content must have empty body");
            }
        }
        if let Some(allow) = expected_allow {
            assert!(
                headers.contains(&format!("Allow: {}\r\n", allow)),
                "Missing Allow: {} in:\n{}",
                allow,
                headers
            );
        }
    }

    fn parse_port_and_state_from_auth_url(auth_url: &str) -> (u16, String) {
        let query = auth_url
            .split_once('?')
            .expect("auth_url must contain query")
            .1;
        let mut port = None;
        let mut state = None;
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                match k {
                    "port" => port = v.parse::<u16>().ok(),
                    "state" => state = Some(v.to_string()),
                    _ => {}
                }
            }
        }
        (
            port.expect("auth_url missing valid port"),
            state.expect("auth_url missing state"),
        )
    }

    #[test]
    fn test_p15_all_responses_enforce_security_headers_and_zero_cors() {
        let state = "p15_all_headers_state_0123456789";

        // 200 OK (HTML + SUCCESS_HTML_CSP)
        let r200 = match handle_loopback_request(
            format!("GET /callback?state={}&idToken=tok_ok HTTP/1.1", state).as_bytes(),
            state,
        ) {
            LoopbackDecision::AuthSuccess { response, .. } => response,
            other => panic!("Expected 200 OK, got {:?}", other),
        };
        assert!(r200.starts_with("HTTP/1.1 200 OK\r\n"));
        assert_common_security_headers(
            &r200,
            SUCCESS_HTML_CSP,
            Some(split_http_response(&r200).1.len()),
            None,
        );

        // 204 No Content (OPTIONS, no Content-Length per RFC 9110)
        for req in [
            b"OPTIONS /callback HTTP/1.1".as_slice(),
            b"OPTIONS * HTTP/1.1".as_slice(),
        ] {
            let r204 = match handle_loopback_request(req, state) {
                LoopbackDecision::RespondAndContinue { response } => response,
                other => panic!("Expected 204 No Content, got {:?}", other),
            };
            assert!(r204.starts_with("HTTP/1.1 204 No Content\r\n"));
            assert_common_security_headers(&r204, NON_HTML_CSP, None, None);
        }

        // 404 Not Found
        let r404 = match handle_loopback_request(b"GET /favicon.ico HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => response,
            other => panic!("Expected 404, got {:?}", other),
        };
        assert!(r404.starts_with("HTTP/1.1 404 Not Found\r\n"));
        assert_common_security_headers(&r404, NON_HTML_CSP, Some(0), None);

        // 405 Method Not Allowed
        let r405 = match handle_loopback_request(
            format!("POST /callback?state={}&idToken=tok HTTP/1.1", state).as_bytes(),
            state,
        ) {
            LoopbackDecision::RespondAndContinue { response } => response,
            other => panic!("Expected 405, got {:?}", other),
        };
        assert!(r405.starts_with("HTTP/1.1 405 Method Not Allowed\r\n"));
        assert_common_security_headers(&r405, NON_HTML_CSP, Some(0), Some("GET, OPTIONS"));

        // 400 non-HTML paths (malformed line, invalid UTF-8, bare LF, non-/callback, IncompleteHeaders)
        for raw_req in [
            b"GET".as_slice(),
            b"".as_slice(),
            b"\xff\xfe".as_slice(),
            b"GET /callback\nHost: x".as_slice(),
            b"GET /wrong HTTP/1.1".as_slice(),
        ] {
            let r400 = match handle_loopback_request(raw_req, state) {
                LoopbackDecision::RespondAndContinue { response } => response,
                other => panic!("Expected 400, got {:?}", other),
            };
            assert!(r400.starts_with("HTTP/1.1 400 Bad Request\r\n"));
            assert_common_security_headers(&r400, NON_HTML_CSP, Some(0), None);
        }

        let r400_incomplete =
            format_header_error_response(&HeaderReadError::IncompleteHeaders).unwrap();
        assert!(r400_incomplete.starts_with("HTTP/1.1 400 Bad Request\r\n"));
        assert_common_security_headers(&r400_incomplete, NON_HTML_CSP, Some(0), None);

        // 408 Request Timeout
        let r408 = format_header_error_response(&HeaderReadError::TimedOut).unwrap();
        assert!(r408.starts_with("HTTP/1.1 408 Request Timeout\r\n"));
        assert_common_security_headers(&r408, NON_HTML_CSP, Some(0), None);

        // 403 Forbidden, 400 param_error, 400 missing token, 414, 431 (HTML + ERROR_HTML_CSP)
        let r403 = match handle_loopback_request(b"GET /callback?state=bad HTTP/1.1", state) {
            LoopbackDecision::RespondAndContinue { response } => response,
            other => panic!("Expected 403, got {:?}", other),
        };
        assert!(r403.starts_with("HTTP/1.1 403 Forbidden\r\n"));

        let r400_err = match handle_loopback_request(
            format!("GET /callback?state={}&error=access_denied HTTP/1.1", state).as_bytes(),
            state,
        ) {
            LoopbackDecision::AuthError { response, .. } => response,
            other => panic!("Expected AuthError 400, got {:?}", other),
        };
        assert!(r400_err.starts_with("HTTP/1.1 400 Bad Request\r\n"));

        let r400_missing = match handle_loopback_request(
            format!("GET /callback?state={} HTTP/1.1", state).as_bytes(),
            state,
        ) {
            LoopbackDecision::RespondAndContinue { response } => response,
            other => panic!("Expected 400 missing token, got {:?}", other),
        };
        assert!(r400_missing.starts_with("HTTP/1.1 400 Bad Request\r\n"));

        let r414 = format_header_error_response(&HeaderReadError::UriTooLong).unwrap();
        assert!(r414.starts_with("HTTP/1.1 414 URI Too Long\r\n"));

        let r431 = format_header_error_response(&HeaderReadError::HeadersTooLarge).unwrap();
        assert!(r431.starts_with("HTTP/1.1 431 Request Header Fields Too Large\r\n"));

        for html_resp in [r403, r400_err, r400_missing, r414, r431] {
            let (_, body) = split_http_response(&html_resp);
            assert_common_security_headers(&html_resp, ERROR_HTML_CSP, Some(body.len()), None);
        }

        // 503 Service Unavailable
        let r503 = std::str::from_utf8(SERVICE_UNAVAILABLE_RESPONSE)
            .expect("SERVICE_UNAVAILABLE_RESPONSE must be valid UTF-8");
        assert!(r503.starts_with("HTTP/1.1 503 Service Unavailable\r\n"));
        assert_eq!(
            r503,
            build_empty_response("HTTP/1.1 503 Service Unavailable", "", true)
        );
        assert_common_security_headers(r503, NON_HTML_CSP, Some(0), None);
    }

    #[test]
    fn test_p15_strict_request_line_parsing_and_method_validation() {
        let state = "p15_strict_parse_state_01234567";

        let malformed_lines: &[&[u8]] = &[
            b"",
            b"GET",
            b"GET /callback",
            b"GET /callback HTTP/1.1 EXTRA",
            b" GET /callback HTTP/1.1",
            b"GET /callback HTTP/1.1 ",
            b"GET  /callback HTTP/1.1",
            b"GET\t/callback\tHTTP/1.1",
            "GET\u{00A0}/callback\u{00A0}HTTP/1.1".as_bytes(),
            b"\x00 /callback HTTP/1.1",
            b"GET /\x00 HTTP/1.1",
            b"GET /callback?x=\x7f HTTP/1.1",
            b"G@T /callback HTTP/1.1",
            b"GET /callback HTTP/0.9",
            b"GET /callback HTTP/2.0",
            b"GET /callback HTTP/9.9",
            b"GET http://evil.example/callback HTTP/1.1",
            b"GET * HTTP/1.1",
            b"POST * HTTP/1.1",
            b"GET /callback\nHost: 127.0.0.1",
            b"GET /\xff\xfe HTTP/1.1",
        ];

        for line in malformed_lines {
            match handle_loopback_request(line, state) {
                LoopbackDecision::RespondAndContinue { response } => {
                    assert!(
                        response.starts_with("HTTP/1.1 400 Bad Request\r\n"),
                        "Expected 400 for {:?}, got: {}",
                        line,
                        response
                    );
                    assert_common_security_headers(&response, NON_HTML_CSP, Some(0), None);
                }
                other => panic!(
                    "Expected 400 RespondAndContinue for {:?}, got {:?}",
                    line, other
                ),
            }
        }

        // Valid non-GET/OPTIONS methods -> 405 Method Not Allowed (even with valid callback params)
        for method in ["POST", "PUT", "DELETE", "HEAD", "PATCH"] {
            let req = format!(
                "{} /callback?state={}&idToken=should_not_auth HTTP/1.1",
                method, state
            );
            match handle_loopback_request(req.as_bytes(), state) {
                LoopbackDecision::RespondAndContinue { response } => {
                    assert!(
                        response.starts_with("HTTP/1.1 405 Method Not Allowed\r\n"),
                        "Expected 405 for method {}, got: {}",
                        method,
                        response
                    );
                    assert_common_security_headers(
                        &response,
                        NON_HTML_CSP,
                        Some(0),
                        Some("GET, OPTIONS"),
                    );
                }
                other => panic!("Expected 405 for method {}, got {:?}", method, other),
            }
        }

        // Valid HTTP/1.0 GET callback succeeds
        let req_10 = format!("GET /callback?state={}&idToken=http10_tok HTTP/1.0", state);
        match handle_loopback_request(req_10.as_bytes(), state) {
            LoopbackDecision::AuthSuccess { response, tokens } => {
                assert!(response.starts_with("HTTP/1.1 200 OK\r\n"));
                assert_eq!(tokens.id_token, "http10_tok");
                assert_common_security_headers(
                    &response,
                    SUCCESS_HTML_CSP,
                    Some(split_http_response(&response).1.len()),
                    None,
                );
            }
            other => panic!("Expected 200 OK for HTTP/1.0 callback, got {:?}", other),
        }
    }

    #[test]
    fn test_p15_live_loopback_headers_cors_and_malformed_requests() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind failed");
        let port = listener.local_addr().unwrap().port();
        let expected_state = "live_p15_http_probe_state_012345".to_string();

        let server_state = expected_state.clone();
        let server_thread = std::thread::spawn(move || {
            run_loopback_auth_server(
                listener,
                &server_state,
                std::time::Duration::from_secs(5),
                std::time::Duration::from_millis(250),
                8,
            )
        });

        let send_raw = |raw: &[u8]| -> String {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let _ = client.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            client.write_all(raw).unwrap();
            client.flush().unwrap();
            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            resp
        };

        // 1) OPTIONS preflight -> 204, zero CORS, all security headers, no Content-Length
        let r204 = send_raw(
            format!(
                "OPTIONS /callback HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: https://evil.example\r\n\r\n",
                port
            )
            .as_bytes(),
        );
        assert!(r204.starts_with("HTTP/1.1 204 No Content\r\n"));
        assert_common_security_headers(&r204, NON_HTML_CSP, None, None);

        // 2) POST with valid state+token -> 405, does not complete auth
        let r405 = send_raw(
            format!(
                "POST /callback?state={}&idToken=sneaky HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                expected_state, port
            )
            .as_bytes(),
        );
        assert!(r405.starts_with("HTTP/1.1 405 Method Not Allowed\r\n"));
        assert_common_security_headers(&r405, NON_HTML_CSP, Some(0), Some("GET, OPTIONS"));

        // 3) Malformed request lines -> 400 with security headers
        for malformed in [
            b"GET\r\n\r\n".as_slice(),
            b"\r\n\r\n".as_slice(),
            b"\x00\xff\xfe\r\n\r\n".as_slice(),
            b"GET /callback HTTP/9.9\r\n\r\n".as_slice(),
            b"GET /wrong HTTP/1.1\r\n\r\n".as_slice(),
        ] {
            let r400 = send_raw(malformed);
            assert!(
                r400.starts_with("HTTP/1.1 400 Bad Request\r\n"),
                "Expected 400 for {:?}, got: {}",
                malformed,
                r400
            );
            assert_common_security_headers(&r400, NON_HTML_CSP, Some(0), None);
        }

        // 4) 404 Not Found
        let r404 = send_raw(b"GET /favicon.ico HTTP/1.1\r\n\r\n");
        assert!(r404.starts_with("HTTP/1.1 404 Not Found\r\n"));
        assert_common_security_headers(&r404, NON_HTML_CSP, Some(0), None);

        // 5) 403 Forbidden
        let r403 = send_raw(b"GET /callback?state=wrong&idToken=bad HTTP/1.1\r\n\r\n");
        assert!(r403.starts_with("HTTP/1.1 403 Forbidden\r\n"));
        assert_common_security_headers(
            &r403,
            ERROR_HTML_CSP,
            Some(split_http_response(&r403).1.len()),
            None,
        );

        // 6) 408 Request Timeout (stalled header)
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let _ = client.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            client
                .write_all(b"GET /callback?state=stalled HTTP/1.1\r\n")
                .unwrap();
            client.flush().unwrap();
            let mut r408 = String::new();
            client.read_to_string(&mut r408).unwrap();
            assert!(r408.starts_with("HTTP/1.1 408 Request Timeout\r\n"));
            assert_common_security_headers(&r408, NON_HTML_CSP, Some(0), None);
        }

        // 7) 200 OK valid callback completes server cleanly
        let r200 = send_raw(
            format!(
                "GET /callback?state={}&idToken=live_p15_ok HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                expected_state, port
            )
            .as_bytes(),
        );
        assert!(r200.starts_with("HTTP/1.1 200 OK\r\n"));
        assert_common_security_headers(
            &r200,
            SUCCESS_HTML_CSP,
            Some(split_http_response(&r200).1.len()),
            None,
        );

        let tokens = server_thread
            .join()
            .expect("server panicked")
            .expect("server should succeed");
        assert_eq!(tokens.id_token, "live_p15_ok");
    }

    #[test]
    fn test_p15_single_flight_guard_barrier_race_and_drop_release() {
        use std::sync::{Arc, Barrier};

        let flag = Arc::new(AtomicBool::new(false));
        let thread_count = 16usize;
        let start_barrier = Arc::new(Barrier::new(thread_count));
        let acquired_barrier = Arc::new(Barrier::new(thread_count + 1));
        let release_barrier = Arc::new(Barrier::new(thread_count + 1));

        let mut handles = Vec::with_capacity(thread_count);
        for _ in 0..thread_count {
            let f = Arc::clone(&flag);
            let sb = Arc::clone(&start_barrier);
            let ab = Arc::clone(&acquired_barrier);
            let rb = Arc::clone(&release_barrier);
            handles.push(std::thread::spawn(move || {
                sb.wait();
                let res = AuthInFlightGuard::try_acquire(&f);
                // Hold any acquired guard across acquired_barrier + release_barrier so
                // no slow thread can race a second acquire before all 16 threads finish.
                ab.wait();
                rb.wait();
                match res {
                    Ok(guard) => {
                        drop(guard);
                        Ok(())
                    }
                    Err(e) => Err(e),
                }
            }));
        }

        // All 16 threads have executed try_acquire; winner still holds the guard
        acquired_barrier.wait();
        assert!(flag.load(Ordering::Acquire));
        release_barrier.wait();

        let mut winners = 0usize;
        let mut rejected = 0usize;
        for h in handles {
            match h.join().expect("race thread panicked") {
                Ok(()) => winners += 1,
                Err(msg) => {
                    assert_eq!(msg, AUTH_IN_PROGRESS_ERROR);
                    rejected += 1;
                }
            }
        }
        assert_eq!(winners, 1);
        assert_eq!(rejected, thread_count - 1);
        assert!(!flag.load(Ordering::Acquire));

        // Guard can be re-acquired cleanly after winner dropped
        let next_guard =
            AuthInFlightGuard::try_acquire(&flag).expect("Guard must be reusable after release");
        assert!(flag.load(Ordering::Acquire));
        drop(next_guard);
        assert!(!flag.load(Ordering::Acquire));
    }

    #[test]
    fn test_p15_live_loopback_single_flight_active_rejection_and_sequential_reuse() {
        use std::io::{Read, Write};
        use std::net::TcpStream;
        use std::sync::{mpsc, Arc, Barrier};

        let auth_in_progress = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel::<String>();

        let flag1 = Arc::clone(&auth_in_progress);
        let session1 = std::thread::spawn(move || {
            run_guarded_auth_session(
                &flag1,
                std::time::Duration::from_secs(5),
                std::time::Duration::from_secs(2),
                MAX_LOOPBACK_WORKERS,
                move |auth_url| {
                    tx.send(auth_url.to_string()).unwrap();
                    Ok(())
                },
            )
        });

        let auth_url1 = rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .expect("session1 did not invoke launch_browser");
        let (port1, state1) = parse_port_and_state_from_auth_url(&auth_url1);
        assert!(auth_in_progress.load(Ordering::Acquire));

        // While session1 is live, 8 concurrent attempts must fail immediately without launching a browser
        let race_n = 8usize;
        let barrier = Arc::new(Barrier::new(race_n));
        let mut concurrent_handles = Vec::with_capacity(race_n);
        for _ in 0..race_n {
            let f = Arc::clone(&auth_in_progress);
            let b = Arc::clone(&barrier);
            concurrent_handles.push(std::thread::spawn(move || {
                b.wait();
                run_guarded_auth_session(
                    &f,
                    std::time::Duration::from_secs(5),
                    std::time::Duration::from_secs(2),
                    MAX_LOOPBACK_WORKERS,
                    |_url| panic!("Concurrent rejected caller must never launch browser"),
                )
            }));
        }

        for h in concurrent_handles {
            let err = h
                .join()
                .expect("concurrent caller panicked")
                .expect_err("concurrent caller must be rejected");
            assert_eq!(err, AUTH_IN_PROGRESS_ERROR);
        }
        assert!(auth_in_progress.load(Ordering::Acquire));

        // Complete session1 over live TCP
        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port1)).unwrap();
            let req = format!(
                "GET /callback?state={}&idToken=first_ok HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                state1, port1
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();
            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 200 OK\r\n"));
            assert_common_security_headers(
                &resp,
                SUCCESS_HTML_CSP,
                Some(split_http_response(&resp).1.len()),
                None,
            );
        }

        let tokens1 = session1
            .join()
            .expect("session1 panicked")
            .expect("session1 should succeed");
        assert_eq!(tokens1.id_token, "first_ok");
        assert!(!auth_in_progress.load(Ordering::Acquire));
        assert!(
            TcpStream::connect(format!("127.0.0.1:{}", port1)).is_err(),
            "Port1 must be closed after session1 returns"
        );

        // Sequential second session must succeed cleanly
        let (tx2, rx2) = mpsc::channel::<String>();
        let flag2 = Arc::clone(&auth_in_progress);
        let session2 = std::thread::spawn(move || {
            run_guarded_auth_session(
                &flag2,
                std::time::Duration::from_secs(5),
                std::time::Duration::from_secs(2),
                MAX_LOOPBACK_WORKERS,
                move |auth_url| {
                    tx2.send(auth_url.to_string()).unwrap();
                    Ok(())
                },
            )
        });

        let auth_url2 = rx2
            .recv_timeout(std::time::Duration::from_secs(2))
            .expect("session2 did not invoke launch_browser");
        let (port2, state2) = parse_port_and_state_from_auth_url(&auth_url2);
        assert_ne!(state1, state2);

        {
            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port2)).unwrap();
            let req = format!(
                "GET /callback?state={}&idToken=second_ok HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                state2, port2
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();
            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 200 OK\r\n"));
        }

        let tokens2 = session2
            .join()
            .expect("session2 panicked")
            .expect("session2 should succeed");
        assert_eq!(tokens2.id_token, "second_ok");
        assert!(!auth_in_progress.load(Ordering::Acquire));
        assert!(
            TcpStream::connect(format!("127.0.0.1:{}", port2)).is_err(),
            "Port2 must be closed after session2 returns"
        );
    }

    #[test]
    fn test_p15_single_flight_releases_on_launch_error_auth_error_timeout_and_panic() {
        use std::io::{Read, Write};
        use std::net::TcpStream;
        use std::sync::{mpsc, Arc};

        let auth_in_progress = Arc::new(AtomicBool::new(false));

        // 1) Browser launch failure releases guard and closes bound socket
        let mut launch_port = 0u16;
        let launch_err = run_guarded_auth_session(
            &auth_in_progress,
            std::time::Duration::from_secs(2),
            std::time::Duration::from_secs(1),
            8,
            |auth_url| {
                let (p, _) = parse_port_and_state_from_auth_url(auth_url);
                launch_port = p;
                Err("Failed to launch system browser: simulated".to_string())
            },
        )
        .expect_err("Expected browser launch error");
        assert_eq!(launch_err, "Failed to launch system browser: simulated");
        assert!(!auth_in_progress.load(Ordering::Acquire));
        assert!(TcpStream::connect(format!("127.0.0.1:{}", launch_port)).is_err());

        // 2) Loopback AuthError (?error=access_denied) releases guard and closes socket
        {
            let (tx, rx) = mpsc::channel::<String>();
            let f = Arc::clone(&auth_in_progress);
            let h = std::thread::spawn(move || {
                run_guarded_auth_session(
                    &f,
                    std::time::Duration::from_secs(3),
                    std::time::Duration::from_secs(1),
                    8,
                    move |auth_url| {
                        tx.send(auth_url.to_string()).unwrap();
                        Ok(())
                    },
                )
            });
            let url = rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
            let (port, state) = parse_port_and_state_from_auth_url(&url);

            let mut client = TcpStream::connect(format!("127.0.0.1:{}", port)).unwrap();
            let req = format!(
                "GET /callback?state={}&error=access_denied HTTP/1.1\r\n\r\n",
                state
            );
            client.write_all(req.as_bytes()).unwrap();
            client.flush().unwrap();
            let mut resp = String::new();
            client.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 400 Bad Request\r\n"));

            let err = h.join().unwrap().expect_err("Expected AuthError");
            assert_eq!(err, "Browser authentication error: access_denied");
            assert!(!auth_in_progress.load(Ordering::Acquire));
            assert!(TcpStream::connect(format!("127.0.0.1:{}", port)).is_err());
        }

        // 3) Accept timeout releases guard and closes socket
        let mut timeout_port = 0u16;
        let timeout_err = run_guarded_auth_session(
            &auth_in_progress,
            std::time::Duration::from_millis(120),
            std::time::Duration::from_secs(1),
            8,
            |auth_url| {
                let (p, _) = parse_port_and_state_from_auth_url(auth_url);
                timeout_port = p;
                Ok(())
            },
        )
        .expect_err("Expected timeout Err");
        assert!(timeout_err.contains("timed out"));
        assert!(!auth_in_progress.load(Ordering::Acquire));
        assert!(TcpStream::connect(format!("127.0.0.1:{}", timeout_port)).is_err());

        // 4) Panic inside launch callback unwinds guard and closes socket
        let panic_port = Arc::new(std::sync::atomic::AtomicU16::new(0));
        let panic_port_clone = Arc::clone(&panic_port);
        let flag_for_panic = Arc::clone(&auth_in_progress);
        let panic_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run_guarded_auth_session(
                &flag_for_panic,
                std::time::Duration::from_secs(2),
                std::time::Duration::from_secs(1),
                8,
                move |auth_url| {
                    let (p, _) = parse_port_and_state_from_auth_url(auth_url);
                    panic_port_clone.store(p, Ordering::Release);
                    panic!("simulated panic in auth task");
                },
            )
        }));
        assert!(panic_res.is_err());
        assert!(!auth_in_progress.load(Ordering::Acquire));
        let captured_panic_port = panic_port.load(Ordering::Acquire);
        assert_ne!(captured_panic_port, 0);
        assert!(TcpStream::connect(format!("127.0.0.1:{}", captured_panic_port)).is_err());

        // 5) Guard remains usable after all failure modes
        let final_guard = AuthInFlightGuard::try_acquire(&auth_in_progress)
            .expect("Guard must remain acquirable after error/timeout/panic");
        drop(final_guard);
        assert!(!auth_in_progress.load(Ordering::Acquire));
    }
}
