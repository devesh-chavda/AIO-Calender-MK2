# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Preserve Capacitor bridge & plugin reflection targets (R8 full mode defense-in-depth,
# including plugins that do not ship consumerProguardFiles)
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * {
    public <init>();
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.Permission <methods>;
    @com.getcapacitor.PluginMethod public <methods>;
}
-keep public class * extends com.getcapacitor.Plugin {
    public <init>();
    *;
}
-keep @interface com.getcapacitor.annotation.** { *; }
-keep @interface com.getcapacitor.PluginMethod { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}

# Explicit keeps for registered Capacitor plugins and bridge payload types
-keep public class com.aiocalender.AIOAlarmPlugin { *; }
-keep public class com.codetrixstudio.capacitor.GoogleAuth.GoogleAuth { *; }
-keep public class com.capacitorjs.plugins.localnotifications.LocalNotificationsPlugin { *; }
-keep class com.getcapacitor.JSObject { *; }
-keep class com.getcapacitor.JSArray { *; }
-keep class com.getcapacitor.PluginCall { *; }
-keep class com.getcapacitor.PluginResult { *; }
-keep class androidx.activity.result.ActivityResult { *; }

# Preserve WebView JavascriptInterface bridge methods
-keepclassmembers class com.getcapacitor.MessageHandler {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Preserve AndroidManifest entry points (without blanket-keeping com.aiocalender.**
# so internal classes such as AIOAlarmScheduler and AIOAlarmStorage minify/obfuscate)
-keep public class com.aiocalender.MainActivity {
    public <init>();
}
-keep public class com.aiocalender.AIOAlarmReceiver {
    public <init>();
    public void onReceive(android.content.Context, android.content.Intent);
}
-keep public class com.aiocalender.AIOBootReceiver {
    public <init>();
    public void onReceive(android.content.Context, android.content.Intent);
}

# Strip verbose and debug logs in release builds (requires proguard-android-optimize.txt)
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}

# Preserve line numbers for mapping.txt de-obfuscation while hiding source filenames
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
