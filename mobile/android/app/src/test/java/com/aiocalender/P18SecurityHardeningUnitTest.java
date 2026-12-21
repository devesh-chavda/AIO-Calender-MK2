package com.aiocalender;

import org.junit.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.xml.parsers.DocumentBuilderFactory;

import static org.junit.Assert.*;

public class P18SecurityHardeningUnitTest {

    private static final String ANDROID_NS = "http://schemas.android.com/apk/res/android";
    private static final String TOOLS_NS = "http://schemas.android.com/tools";

    private File locateAppFile(String relativeToApp) {
        String[] prefixes = {
            "",
            "app/",
            "mobile/android/app/"
        };
        for (String prefix : prefixes) {
            File candidate = new File(prefix + relativeToApp);
            if (candidate.exists()) {
                return candidate;
            }
        }
        fail("Could not locate " + relativeToApp + " from working directory: " + new File(".").getAbsolutePath());
        return null;
    }

    private Document parseXml(File file) throws Exception {
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        return factory.newDocumentBuilder().parse(file);
    }

    private Element findComponentByName(Document doc, String tagName, String componentName) {
        NodeList nodes = doc.getElementsByTagName(tagName);
        for (int i = 0; i < nodes.getLength(); i++) {
            Element el = (Element) nodes.item(i);
            if (componentName.equals(el.getAttributeNS(ANDROID_NS, "name"))) {
                return el;
            }
        }
        return null;
    }

    private String readText(File file) throws Exception {
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }

    private static String extractBraceBlock(String source, String headerRegex) {
        Matcher matcher = Pattern.compile(headerRegex).matcher(source);
        assertTrue("Expected block matching: " + headerRegex, matcher.find());
        int openBraceIndex = source.indexOf('{', matcher.start());
        assertTrue("Expected '{' after block header", openBraceIndex >= 0);

        int depth = 0;
        for (int i = openBraceIndex; i < source.length(); i++) {
            char c = source.charAt(i);
            if (c == '{') {
                depth++;
            } else if (c == '}') {
                depth--;
                if (depth == 0) {
                    return source.substring(openBraceIndex + 1, i);
                }
            }
        }
        fail("Unclosed brace block for: " + headerRegex);
        return "";
    }

    @Test
    public void manifest_disablesAllBackups_andPreservesDirectBootComponents() throws Exception {
        Document doc = parseXml(locateAppFile("src/main/AndroidManifest.xml"));

        NodeList apps = doc.getElementsByTagName("application");
        assertEquals(1, apps.getLength());
        Element application = (Element) apps.item(0);

        assertEquals("false", application.getAttributeNS(ANDROID_NS, "allowBackup"));
        assertEquals("false", application.getAttributeNS(ANDROID_NS, "fullBackupContent"));
        assertEquals("@xml/data_extraction_rules", application.getAttributeNS(ANDROID_NS, "dataExtractionRules"));

        // Preserve P11 & P17 component invariants
        Element mainActivity = findComponentByName(doc, "activity", ".MainActivity");
        assertNotNull(mainActivity);
        assertFalse("true".equals(mainActivity.getAttributeNS(ANDROID_NS, "directBootAware")));
        assertEquals("true", mainActivity.getAttributeNS(ANDROID_NS, "showWhenLocked"));
        assertEquals("true", mainActivity.getAttributeNS(ANDROID_NS, "turnScreenOn"));

        Element alarmReceiver = findComponentByName(doc, "receiver", ".AIOAlarmReceiver");
        assertNotNull(alarmReceiver);
        assertEquals("true", alarmReceiver.getAttributeNS(ANDROID_NS, "directBootAware"));
        assertEquals("false", alarmReceiver.getAttributeNS(ANDROID_NS, "exported"));

        Element bootReceiver = findComponentByName(doc, "receiver", ".AIOBootReceiver");
        assertNotNull(bootReceiver);
        assertEquals("true", bootReceiver.getAttributeNS(ANDROID_NS, "directBootAware"));
        NodeList bootActions = bootReceiver.getElementsByTagName("action");
        assertEquals(2, bootActions.getLength());
        Set<String> actionNames = new HashSet<>();
        for (int i = 0; i < bootActions.getLength(); i++) {
            actionNames.add(((Element) bootActions.item(i)).getAttributeNS(ANDROID_NS, "name"));
        }
        assertTrue(actionNames.contains("android.intent.action.BOOT_COMPLETED"));
        assertTrue(actionNames.contains("android.intent.action.LOCKED_BOOT_COMPLETED"));
    }

    @Test
    public void dataExtractionRules_excludesAllFiveDomainsInCloudAndDeviceTransfer() throws Exception {
        Document doc = parseXml(locateAppFile("src/main/res/xml/data_extraction_rules.xml"));
        Element root = doc.getDocumentElement();
        assertEquals("data-extraction-rules", root.getTagName());
        assertEquals(0, root.getElementsByTagName("include").getLength());

        List<String> expectedDomains = Arrays.asList("root", "file", "database", "sharedpref", "external");
        for (String sectionTag : Arrays.asList("cloud-backup", "device-transfer")) {
            NodeList sections = root.getElementsByTagName(sectionTag);
            assertEquals("Expected single <" + sectionTag + "> element", 1, sections.getLength());
            Element section = (Element) sections.item(0);

            NodeList excludes = section.getElementsByTagName("exclude");
            Set<String> excludedDomains = new HashSet<>();
            for (int i = 0; i < excludes.getLength(); i++) {
                Element ex = (Element) excludes.item(i);
                assertEquals(".", ex.getAttribute("path"));
                excludedDomains.add(ex.getAttribute("domain"));
            }
            assertEquals(new HashSet<>(expectedDomains), excludedDomains);
        }
    }

    @Test
    public void keepXml_preservesDynamicResourcesFromShrinker() throws Exception {
        Document doc = parseXml(locateAppFile("src/main/res/raw/keep.xml"));
        Element root = doc.getDocumentElement();
        assertEquals("resources", root.getTagName());

        String keepAttr = root.getAttributeNS(TOOLS_NS, "keep");
        assertNotNull(keepAttr);
        List<String> kept = new ArrayList<>();
        for (String token : keepAttr.split(",")) {
            String trimmed = token.trim();
            if (!trimmed.isEmpty()) {
                kept.add(trimmed);
            }
        }
        assertTrue("keep.xml must keep @drawable/ic_stat_icon_config_sample", kept.contains("@drawable/ic_stat_icon_config_sample"));
        assertTrue("keep.xml must keep @xml/config", kept.contains("@xml/config"));
    }

    @Test
    public void buildGradle_enablesMinifyAndShrinkResourcesWithOptimizeProguard() throws Exception {
        String gradle = readText(locateAppFile("build.gradle"));
        String buildTypesBlock = extractBraceBlock(gradle, "\\bbuildTypes\\s*\\{");
        String releaseBlock = extractBraceBlock(buildTypesBlock, "\\brelease\\s*\\{");

        assertTrue("release must set minifyEnabled true", Pattern.compile("\\bminifyEnabled\\s+true\\b").matcher(releaseBlock).find());
        assertFalse("release must not set minifyEnabled false", Pattern.compile("\\bminifyEnabled\\s+false\\b").matcher(releaseBlock).find());
        assertTrue("release must set shrinkResources true", Pattern.compile("\\bshrinkResources\\s+true\\b").matcher(releaseBlock).find());
        assertTrue(
            "release must use proguard-android-optimize.txt",
            releaseBlock.contains("getDefaultProguardFile('proguard-android-optimize.txt')")
                || releaseBlock.contains("getDefaultProguardFile(\"proguard-android-optimize.txt\")")
        );
        assertFalse(
            "release must not use non-optimizing proguard-android.txt",
            releaseBlock.contains("'proguard-android.txt'") || releaseBlock.contains("\"proguard-android.txt\"")
        );
        assertTrue(
            "release must include proguard-rules.pro",
            releaseBlock.contains("'proguard-rules.pro'") || releaseBlock.contains("\"proguard-rules.pro\"")
        );
    }

    @Test
    public void proguardRules_keepBridgeAndManifestEntryPoints_stripDebugLogs_andObfuscateInternals() throws Exception {
        String rawRules = readText(locateAppFile("proguard-rules.pro"));
        StringBuilder activeBuilder = new StringBuilder();
        for (String line : rawRules.split("\\r?\\n")) {
            String trimmed = line.trim();
            if (!trimmed.isEmpty() && !trimmed.startsWith("#")) {
                activeBuilder.append(trimmed).append('\n');
            }
        }
        String activeRules = activeBuilder.toString();

        // Capacitor bridge & plugin keeps
        assertTrue(activeRules.contains("@com.getcapacitor.annotation.CapacitorPlugin"));
        assertTrue(activeRules.contains("extends com.getcapacitor.Plugin"));
        assertTrue(activeRules.contains("@com.getcapacitor.PluginMethod"));
        assertTrue(activeRules.contains("@com.getcapacitor.annotation.ActivityCallback"));
        assertTrue(activeRules.contains("@com.getcapacitor.annotation.PermissionCallback"));
        assertTrue(activeRules.contains("@interface com.getcapacitor.annotation.**"));
        assertTrue(activeRules.contains("@interface com.getcapacitor.PluginMethod"));
        assertTrue(activeRules.contains("com.aiocalender.AIOAlarmPlugin"));
        assertTrue(activeRules.contains("com.codetrixstudio.capacitor.GoogleAuth.GoogleAuth"));
        assertTrue(activeRules.contains("com.capacitorjs.plugins.localnotifications.LocalNotificationsPlugin"));
        assertTrue(activeRules.contains("com.getcapacitor.JSObject"));
        assertTrue(activeRules.contains("com.getcapacitor.JSArray"));
        assertTrue(activeRules.contains("com.getcapacitor.PluginCall"));
        assertTrue(activeRules.contains("com.getcapacitor.PluginResult"));
        assertTrue(activeRules.contains("androidx.activity.result.ActivityResult"));

        // WebView JavascriptInterface keep
        assertTrue(activeRules.contains("com.getcapacitor.MessageHandler"));
        assertTrue(activeRules.contains("@android.webkit.JavascriptInterface"));

        // Manifest entry points kept individually, WITHOUT blanket-keeping com.aiocalender.**
        assertTrue(activeRules.contains("com.aiocalender.MainActivity"));
        assertTrue(activeRules.contains("com.aiocalender.AIOAlarmReceiver"));
        assertTrue(activeRules.contains("com.aiocalender.AIOBootReceiver"));
        assertFalse(
            "Must NOT blanket-keep com.aiocalender.** so internal classes obfuscate",
            Pattern.compile("com\\.aiocalender\\.\\*").matcher(activeRules).find()
        );

        // Log.v / Log.d stripping without stripping isLoggable, Log.w, or Log.e
        String logBlock = extractBraceBlock(activeRules, "-assumenosideeffects\\s+class\\s+android\\.util\\.Log\\s*\\{");
        assertTrue(logBlock.contains("int v(...)"));
        assertTrue(logBlock.contains("int d(...)"));
        assertFalse("Must not strip Log.isLoggable", logBlock.contains("isLoggable"));
        assertFalse("Must not strip Log.w", logBlock.contains("int w("));
        assertFalse("Must not strip Log.e", logBlock.contains("int e("));

        // Stack trace line numbers + renamed SourceFile
        assertTrue(activeRules.contains("-keepattributes SourceFile,LineNumberTable"));
        assertTrue(activeRules.contains("-renamesourcefileattribute SourceFile"));
    }
}
