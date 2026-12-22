/* Pane Killer Setup: installs, updates/repairs and uninstalls Pane Killer.

   Built on the PC with the .NET Framework's own C# compiler (C# 5), by
   installer\build.cmd. So: no $"", no ?., no => members, no out var, no
   nameof; non-ASCII characters only in comments (use \u escapes in strings).

   Installing:
     1. closes Zebar if it's running (Pane Killer's helpers give the taskbar
        back as it closes)
     2. installs Zebar 3.3.1 if it's missing or older (its .msi from
        github.com/glzr-io/zebar; Windows asks for permission)
     3. downloads the newest Pane Killer release (github.com/Farhamfz3/
        Pane-Killer), or uses a PaneKiller-<version>.zip next to Setup.exe,
        checks it against GitHub's SHA-256, and puts its files in
        %USERPROFILE%\.glzr\zebar\MyRetroStyle. Its release-files.txt says
        which files are Pane Killer's: those are replaced, the ones the last
        release had and this one doesn't are removed, nothing else in the
        folder is touched.
     4. tells Zebar to start Pane Killer's widgets (settings.json; the
        glzr-io starter bar, if it was set to start, is switched off and
        remembered so uninstalling can switch it back on), and makes Zebar
        start at sign-in if nothing does yet (HKCU Run "Pane Killer")
     5. adds Pane Killer to Windows' apps list (uninstall from Settings ›
        Apps; a copy of Setup.exe in %LOCALAPPDATA%\Programs\Pane Killer)
        and a Start menu shortcut, then starts Zebar.
   Uninstalling (Setup.exe /uninstall) undoes all of that, and puts back
   Windows' own notification pop-ups and the taskbar. */
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Management;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Pane Killer Setup")]
[assembly: AssemblyDescription("Installs Pane Killer, a retro desktop for Windows")]
[assembly: AssemblyProduct("Pane Killer")]
[assembly: AssemblyCompany("Farhamfz3")]
[assembly: AssemblyCopyright("GPL-3.0")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace PaneKillerSetup {

  static class Program {
    [STAThread]
    static int Main(string[] args) {
      bool uninstall = args.Any(a => a.Equals("/uninstall", StringComparison.OrdinalIgnoreCase));
      Application.EnableVisualStyles();
      Application.SetCompatibleTextRenderingDefault(false);
      try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; } catch (Exception) { }
      bool first;
      using (Mutex m = new Mutex(true, "Local\\PaneKillerSetup", out first)) {
        if (!first) {
          MessageBox.Show("Pane Killer Setup is already open.", "Pane Killer Setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
          return 1;
        }
        Log.Write("---- Setup " + (uninstall ? "/uninstall" : "") + " (" + Application.ExecutablePath + ")");
        Application.Run(new SetupForm(uninstall));
      }
      return 0;
    }
  }

  /* ---------- where things are ---------- */
  static class P {
    public const string Repo = "Farhamfz3/Pane-Killer";
    public const string PackName = "MyRetroStyle";
    public const string ZebarVersion = "3.3.1";
    public const string StarterPack = "glzr-io.starter";
    public static readonly string[] Widgets = { "widget", "dock", "notify", "search" };
    public const string UninstallKey = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PaneKiller";
    public const string RunKey = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    public const string RunName = "Pane Killer";

    public static string Home { get { return Environment.GetFolderPath(Environment.SpecialFolder.UserProfile); } }
    public static string ZebarDir { get { return Path.Combine(Home, ".glzr\\zebar"); } }
    public static string Pack { get { return Path.Combine(ZebarDir, PackName); } }
    public static string ZebarSettings { get { return Path.Combine(ZebarDir, "settings.json"); } }
    public static string Local { get { return Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData); } }
    public static string Data { get { return Path.Combine(Local, "RetroBar"); } }
    public static string Programs { get { return Path.Combine(Local, "Programs\\Pane Killer"); } }
    public static string Shortcut {
      get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Pane Killer.lnk"); }
    }
  }

  static class Log {
    public static readonly string File = Path.Combine(Path.GetTempPath(), "PaneKiller-setup.log");
    static readonly object gate = new object();
    public static void Write(string s) {
      lock (gate) {
        try { System.IO.File.AppendAllText(File, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + s + "\r\n"); } catch (Exception) { }
      }
    }
  }

  /* ---------- the web (GitHub) ---------- */
  class Asset { public string Name, Url, Digest, Version, Page; public long Size; }

  static class Net {
    static readonly JavaScriptSerializer js = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

    static HttpWebRequest Req(string url) {
      HttpWebRequest r = (HttpWebRequest)WebRequest.Create(url);
      r.UserAgent = "PaneKiller-setup";
      r.Accept = "application/vnd.github+json";
      r.AllowAutoRedirect = true;
      r.Timeout = 30000;
      r.ReadWriteTimeout = 30000;
      return r;
    }
    public static Dictionary<string, object> GetJson(string url) {
      try {
        using (HttpWebResponse res = (HttpWebResponse)Req(url).GetResponse())
        using (StreamReader sr = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
          return js.DeserializeObject(sr.ReadToEnd()) as Dictionary<string, object>;
      } catch (WebException e) {
        HttpWebResponse r = e.Response as HttpWebResponse;
        if (r != null && (int)r.StatusCode == 404) throw new Exception("GitHub doesn\u2019t have it (404): " + url);
        if (r != null && ((int)r.StatusCode == 403 || (int)r.StatusCode == 429)) throw new Exception("GitHub asked to wait a while (too many requests from this network). Try again in an hour.");
        throw new Exception("Couldn\u2019t reach GitHub (" + e.Message + "). Is the internet connected?");
      }
    }
    public static string Str(Dictionary<string, object> d, string k) {
      object v;
      return d != null && d.TryGetValue(k, out v) && v != null ? Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture) : "";
    }
    static IEnumerable<Dictionary<string, object>> Assets(Dictionary<string, object> rel) {
      object v;
      if (rel == null || !rel.TryGetValue("assets", out v) || !(v is object[])) yield break;
      foreach (object o in (object[])v) {
        Dictionary<string, object> a = o as Dictionary<string, object>;
        if (a != null) yield return a;
      }
    }
    static Asset ToAsset(Dictionary<string, object> a, string version, string page) {
      Asset x = new Asset();
      x.Name = Str(a, "name"); x.Url = Str(a, "browser_download_url"); x.Digest = Str(a, "digest");
      long size; long.TryParse(Str(a, "size"), out size); x.Size = size;
      x.Version = version; x.Page = page;
      return x;
    }

    // the newest Pane Killer release's zip
    public static Asset LatestPaneKiller() {
      Dictionary<string, object> rel = GetJson("https://api.github.com/repos/" + P.Repo + "/releases/latest");
      string version = Regex.Replace(Str(rel, "tag_name"), "^[vV]", "");
      foreach (Dictionary<string, object> a in Assets(rel))
        if (Regex.IsMatch(Str(a, "name"), "^PaneKiller-[0-9.]+\\.zip$", RegexOptions.IgnoreCase)) return ToAsset(a, version, Str(rel, "html_url"));
      throw new Exception("The newest release on GitHub has no PaneKiller zip.");
    }

    // Zebar's installer for this PC (x64 or ARM64)
    public static Asset ZebarMsi() {
      Dictionary<string, object> rel = GetJson("https://api.github.com/repos/glzr-io/zebar/releases/tags/v" + P.ZebarVersion);
      string arch = (Environment.GetEnvironmentVariable("PROCESSOR_ARCHITEW6432") ?? Environment.GetEnvironmentVariable("PROCESSOR_ARCHITECTURE") ?? "").ToUpperInvariant();
      string want = arch.Contains("ARM64") ? "arm64" : "x64";
      Asset fallback = null;
      foreach (Dictionary<string, object> a in Assets(rel)) {
        string n = Str(a, "name").ToLowerInvariant();
        if (!n.EndsWith(".msi")) continue;
        if (n.Contains(want)) return ToAsset(a, P.ZebarVersion, "");
        if (fallback == null && !n.Contains("arm64") && !n.Contains("x86")) fallback = ToAsset(a, P.ZebarVersion, "");
      }
      if (fallback != null) return fallback;
      throw new Exception("Couldn\u2019t find Zebar " + P.ZebarVersion + "\u2019s installer on GitHub.");
    }

    // downloads a file, checking its size and GitHub's SHA-256 of it
    public static void Download(Asset a, string target, Action<double> progress) {
      string part = target + ".part";
      long got = 0;
      using (HttpWebResponse res = (HttpWebResponse)Req(a.Url).GetResponse())
      using (Stream src = res.GetResponseStream())
      using (FileStream dst = new FileStream(part, FileMode.Create, FileAccess.Write)) {
        long total = res.ContentLength > 0 ? res.ContentLength : a.Size;
        byte[] buf = new byte[65536];
        int n;
        while ((n = src.Read(buf, 0, buf.Length)) > 0) {
          dst.Write(buf, 0, n);
          got += n;
          if (total > 0 && progress != null) progress(Math.Min(1.0, (double)got / total));
        }
      }
      if (a.Size > 0 && got != a.Size) { File.Delete(part); throw new Exception("The download of " + a.Name + " was cut short. Try again."); }
      CheckDigest(part, a.Digest, a.Name);
      if (File.Exists(target)) File.Delete(target);
      File.Move(part, target);
    }
    public static void CheckDigest(string file, string digest, string name) {
      string want = (digest ?? "").Trim().ToLowerInvariant();
      if (!want.StartsWith("sha256:")) return;
      string have;
      using (SHA256 sha = SHA256.Create())
      using (FileStream fs = File.OpenRead(file))
        have = BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
      if (have != want.Substring(7)) {
        File.Delete(file);
        throw new Exception(name + " didn\u2019t match the copy on GitHub (its SHA-256 is different), so it wasn\u2019t used.");
      }
    }
  }

  /* ---------- Zebar on this PC ---------- */
  class ZebarInfo { public string Exe, Version, ProductCode; }

  static class Sys {
    public static int CompareVersions(string a, string b) {
      string[] pa = (a ?? "0").Split('.'), pb = (b ?? "0").Split('.');
      for (int i = 0; i < Math.Max(pa.Length, pb.Length); i++) {
        int x = 0, y = 0;
        if (i < pa.Length) int.TryParse(Regex.Match(pa[i], "^[0-9]+").Value, out x);
        if (i < pb.Length) int.TryParse(Regex.Match(pb[i], "^[0-9]+").Value, out y);
        if (x != y) return x - y;
      }
      return 0;
    }

    public static ZebarInfo FindZebar() {
      ZebarInfo z = new ZebarInfo();
      List<RegistryKey> roots = new List<RegistryKey>();
      try { roots.Add(RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64)); } catch (Exception) { }
      try { roots.Add(RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry32)); } catch (Exception) { }
      try { roots.Add(RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Default)); } catch (Exception) { }
      foreach (RegistryKey root in roots) {
        try {
          using (RegistryKey un = root.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall")) {
            if (un == null) continue;
            foreach (string name in un.GetSubKeyNames()) {
              using (RegistryKey k = un.OpenSubKey(name)) {
                if (k == null || !"Zebar".Equals(k.GetValue("DisplayName") as string)) continue;
                if (name.StartsWith("{")) z.ProductCode = name;
                string ver = k.GetValue("DisplayVersion") as string;
                if (!string.IsNullOrEmpty(ver)) z.Version = ver;
                string loc = k.GetValue("InstallLocation") as string;
                if (!string.IsNullOrEmpty(loc) && File.Exists(Path.Combine(loc, "zebar.exe"))) z.Exe = Path.Combine(loc, "zebar.exe");
              }
            }
          }
        } catch (Exception) { }
        finally { root.Dispose(); }
      }
      if (z.Exe == null) {
        foreach (string pf in new string[] { Environment.GetEnvironmentVariable("ProgramW6432"), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) }) {
          if (string.IsNullOrEmpty(pf)) continue;
          string c = Path.Combine(pf, "glzr.io\\Zebar\\zebar.exe");
          if (File.Exists(c)) { z.Exe = c; break; }
        }
      }
      if (z.Exe == null) {
        foreach (Process p in Process.GetProcessesByName("zebar")) {
          try { z.Exe = p.MainModule.FileName; break; } catch (Exception) { }
        }
      }
      if (z.Exe != null && string.IsNullOrEmpty(z.Version)) {
        try { z.Version = FileVersionInfo.GetVersionInfo(z.Exe).ProductVersion; } catch (Exception) { }
      }
      return z;
    }

    public static bool ZebarRunning() { return Process.GetProcessesByName("zebar").Length > 0; }

    public static string InstalledPackVersion() {
      try {
        string zp = Path.Combine(P.Pack, "zpack.json");
        if (!File.Exists(zp)) return null;
        Dictionary<string, object> d = new JavaScriptSerializer().DeserializeObject(File.ReadAllText(zp)) as Dictionary<string, object>;
        return Net.Str(d, "version");
      } catch (Exception) { return null; }
    }

    public static int Run(string exe, string args, bool elevated, bool wait) { return Run(exe, args, elevated, wait, true); }
    public static int Run(string exe, string args, bool elevated, bool wait, bool hidden) {
      ProcessStartInfo si = new ProcessStartInfo(exe, args);
      si.UseShellExecute = true;
      if (hidden) si.WindowStyle = ProcessWindowStyle.Hidden;
      if (elevated) si.Verb = "runas";
      using (Process p = Process.Start(si)) {
        if (!wait || p == null) return 0;
        p.WaitForExit();
        return p.ExitCode;
      }
    }
    public static bool TaskExists(string name) {
      try {
        ProcessStartInfo si = new ProcessStartInfo("schtasks.exe", "/query /tn \"" + name + "\"");
        si.UseShellExecute = false; si.CreateNoWindow = true;
        si.RedirectStandardOutput = true; si.RedirectStandardError = true;
        using (Process p = Process.Start(si)) {
          p.StandardOutput.ReadToEnd(); p.StandardError.ReadToEnd();
          p.WaitForExit();
          return p.ExitCode == 0;
        }
      } catch (Exception) { return false; }
    }
    public static bool AdminTask() { return TaskExists("\\PaneKiller\\Pane Killer"); }

    // something already starts Zebar at sign-in (a Run entry, a Startup
    // folder shortcut, Pane Killer's "Run as administrator" task, the
    // older "fast start" task)
    public static bool ZebarStartsAtSignIn() {
      if (AdminTask() || TaskExists("\\RetroStyle\\Zebar fast start")) return true;
      List<RegistryKey> runs = new List<RegistryKey>();
      try { runs.Add(Registry.CurrentUser.OpenSubKey(P.RunKey)); } catch (Exception) { }
      try { runs.Add(RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(P.RunKey)); } catch (Exception) { }
      try { runs.Add(RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry32).OpenSubKey(P.RunKey)); } catch (Exception) { }
      bool found = false;
      foreach (RegistryKey k in runs) {
        if (k == null) continue;
        using (k) {
          foreach (string n in k.GetValueNames()) {
            if (n == P.RunName) continue; // (ours: checked by the caller)
            string v = Convert.ToString(k.GetValue(n));
            if (v.IndexOf("zebar", StringComparison.OrdinalIgnoreCase) >= 0) found = true;
          }
        }
      }
      if (found) return true;
      foreach (string dir in new string[] { Environment.GetFolderPath(Environment.SpecialFolder.Startup), Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup) }) {
        try {
          if (Directory.Exists(dir) && Directory.GetFiles(dir, "*zebar*").Length > 0) return true;
        } catch (Exception) { }
      }
      return false;
    }

    // Pane Killer's helpers (hidden PowerShells running helper.ps1)
    public static List<int> HelperPids() {
      List<int> l = new List<int>();
      try {
        using (ManagementObjectSearcher s = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='powershell.exe'"))
          foreach (ManagementObject o in s.Get()) {
            string cl = Convert.ToString(o["CommandLine"]);
            if (cl.IndexOf("helper.ps1", StringComparison.OrdinalIgnoreCase) >= 0 && cl.IndexOf("-token", StringComparison.OrdinalIgnoreCase) >= 0)
              l.Add(Convert.ToInt32(o["ProcessId"]));
          }
      } catch (Exception) { }
      return l;
    }

    /* Closes Zebar. Pane Killer's helpers notice and give back the taskbar
       and Windows' notification pop-ups; whatever is left after 8 s is done
       here (Tidy). With "Run as administrator" on, Zebar runs with
       administrator rights, so closing it needs them too (Windows asks). */
    public static void CloseZebar() {
      bool denied = false;
      foreach (Process p in Process.GetProcessesByName("zebar")) {
        try { p.Kill(); p.WaitForExit(5000); }
        catch (Win32Exception) { denied = true; }
        catch (Exception) { }
      }
      if (denied) {
        Log.Write("zebar runs as administrator: closing it with taskkill (elevated)");
        try { Run("taskkill.exe", "/f /im zebar.exe", true, true); }
        catch (Win32Exception) { throw new Exception("Zebar is running as administrator, and closing it needs your permission. Say yes to Windows\u2019 prompt, or quit Pane Killer from its power menu first."); }
      }
      DateTime until = DateTime.Now.AddSeconds(8);
      while (DateTime.Now < until && HelperPids().Count > 0) Thread.Sleep(400);
      foreach (int pid in HelperPids()) {
        try { Process.GetProcessById(pid).Kill(); } catch (Exception) { }
      }
      Tidy();
    }

    /* The taskbar and Windows' notification pop-ups back, with Pane
       Killer's own code (its newest compiled RetroBar DLL), as helper.ps1's
       QuitShell does; then Windows' pop-ups from the backup file, in case
       there's no DLL. */
    public static void Tidy() {
      try {
        if (Directory.Exists(P.Data)) {
          FileInfo dll = new DirectoryInfo(P.Data).GetFiles("RetroBar-*.dll").OrderByDescending(f => f.LastWriteTimeUtc).FirstOrDefault();
          if (dll != null) {
            Assembly asm = Assembly.LoadFrom(dll.FullName);
            Call(asm, "RetroBar.Pulse", "SetTaskbarHidden", false);
            Call(asm, "RetroBar.Win", "SetAutoHide", false);
            Call(asm, "RetroBar.Win", "ShowTaskbar");
            Call(asm, "RetroBar.Win", "RestoreWorkArea");
            Call(asm, "RetroBar.Banners", "Set", false);
          }
        }
      } catch (Exception e) { Log.Write("tidy (dll): " + e.Message); }
      try { RestoreBanners(); } catch (Exception e) { Log.Write("tidy (pop-ups): " + e.Message); }
    }
    static void Call(Assembly asm, string type, string method, params object[] args) {
      try {
        Type t = asm.GetType(type);
        if (t == null) return;
        MethodInfo m = t.GetMethod(method, BindingFlags.Public | BindingFlags.Static);
        if (m != null) m.Invoke(null, args);
      } catch (Exception e) { Log.Write("tidy: " + type + "." + method + ": " + e.Message); }
    }
    [ComImport, Guid("F53321FA-34F8-4B7F-B9A3-361877CB94CF")]
    class QuietHoursSettingsCom { }
    [ComImport, Guid("6BFF4732-81EC-4FFB-AE67-B6C1BC29631F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IQuietHoursSettings {
      [PreserveSig] int get_UserSelectedProfile([MarshalAs(UnmanagedType.LPWStr)] out string profileId);
      [PreserveSig] int put_UserSelectedProfile([MarshalAs(UnmanagedType.LPWStr)] string profileId);
    }

    // Fallback when no RetroBar DLL is around: restores both the new
    // QuietHours DND backup and any legacy per-app banners-backup.txt.
    static void RestoreBanners() {
      string dndFile = Path.Combine(P.Data, "dnd-backup.txt");
      if (File.Exists(dndFile)) {
        try {
          string saved = File.ReadAllText(dndFile).Trim();
          if (saved.Length > 0) {
            object obj = null;
            try {
              obj = new QuietHoursSettingsCom();
              IQuietHoursSettings qh = (IQuietHoursSettings)obj;
              string cur;
              if (qh.get_UserSelectedProfile(out cur) == 0 &&
                  string.Equals(cur, "Microsoft.QuietHoursProfile.AlarmsOnly", StringComparison.OrdinalIgnoreCase)) {
                qh.put_UserSelectedProfile(saved);
              }
            } finally {
              if (obj != null) try { Marshal.ReleaseComObject(obj); } catch (Exception) { }
            }
          }
        } catch (Exception e) { Log.Write("tidy (dnd): " + e.Message); }
        try { File.Delete(dndFile); } catch (Exception) { }
      }
      string file = Path.Combine(P.Data, "banners-backup.txt");
      if (!File.Exists(file)) return;
      using (RegistryKey root = Registry.CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings", true)) {
        foreach (string line in File.ReadAllLines(file)) {
          int tab = line.LastIndexOf('\t');
          if (tab <= 0 || root == null) continue;
          string app = line.Substring(0, tab), old = line.Substring(tab + 1).Trim();
          using (RegistryKey k = root.OpenSubKey(app, true)) {
            if (k == null) continue;
            object v = k.GetValue("ShowBanner");
            if (!(v is int) || (int)v != 0) continue;
            int n;
            if (old == "none") k.DeleteValue("ShowBanner", false);
            else if (int.TryParse(old, out n)) k.SetValue("ShowBanner", n, RegistryValueKind.DWord);
          }
        }
      }
      File.Delete(file);
    }

    public static void StartZebar(string exe) {
      if (AdminTask()) {
        if (Run("schtasks.exe", "/run /tn \"\\PaneKiller\\Pane Killer\"", false, true) == 0) return;
      }
      // through Explorer, so Zebar runs with your normal rights
      Process.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"), "\"" + exe + "\"");
    }

    public static bool SafeRel(string rel) {
      return rel.Length > 0 && !Path.IsPathRooted(rel) && !Regex.IsMatch(rel, "(^|[\\\\/])\\.\\.([\\\\/]|$)") && rel.IndexOf(':') < 0;
    }
    public static List<string> ReadList(string file) {
      List<string> l = new List<string>();
      if (!File.Exists(file)) return l;
      foreach (string raw in File.ReadAllLines(file)) {
        string s = raw.Trim();
        if (s.Length == 0 || s.StartsWith("#")) continue;
        if (SafeRel(s)) l.Add(s.Replace('/', '\\'));
      }
      return l;
    }
  }

  /* ---------- Zebar's settings.json ---------- */
  static class ZebarSettings {
    static readonly JavaScriptSerializer js = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

    static Dictionary<string, object> Read() {
      if (!File.Exists(P.ZebarSettings)) return null;
      try { return js.DeserializeObject(File.ReadAllText(P.ZebarSettings)) as Dictionary<string, object>; }
      catch (Exception e) { throw new Exception("Zebar\u2019s settings.json couldn\u2019t be read (" + e.Message + "). Fix or delete " + P.ZebarSettings + " and try again."); }
    }
    static List<object> Configs(Dictionary<string, object> root) {
      object v;
      if (root != null && root.TryGetValue("startupConfigs", out v) && v is object[]) return new List<object>((object[])v);
      return new List<object>();
    }
    static void Write(Dictionary<string, object> root) {
      Directory.CreateDirectory(P.ZebarDir);
      File.WriteAllText(P.ZebarSettings, Pretty(js.Serialize(root)) + "\n", new UTF8Encoding(false));
    }

    /* Pane Killer's widgets start with Zebar. Returns the starter bar's
       entries that were switched off (to switch back on when uninstalling). */
    public static List<string> AddPaneKiller() {
      Dictionary<string, object> root = Read();
      if (root == null) {
        root = new Dictionary<string, object>();
        root["$schema"] = "https://github.com/glzr-io/zebar/raw/v" + P.ZebarVersion + "/resources/settings-schema.json";
      }
      List<string> removed = new List<string>();
      List<object> keep = new List<object>();
      foreach (object o in Configs(root)) {
        Dictionary<string, object> c = o as Dictionary<string, object>;
        string pack = Net.Str(c, "pack");
        if (pack == P.PackName) continue; // (added again below, in order)
        if (pack == P.StarterPack) { removed.Add(js.Serialize(c)); continue; }
        keep.Add(o);
      }
      foreach (string w in P.Widgets) {
        Dictionary<string, object> c = new Dictionary<string, object>();
        c["pack"] = P.PackName; c["widget"] = w; c["preset"] = "default";
        keep.Add(c);
      }
      root["startupConfigs"] = keep.ToArray();
      Write(root);
      return removed;
    }

    public static void RemovePaneKiller(IEnumerable<string> putBack) {
      Dictionary<string, object> root = Read();
      if (root == null) return;
      List<object> keep = Configs(root).Where(o => Net.Str(o as Dictionary<string, object>, "pack") != P.PackName).ToList();
      foreach (string s in putBack ?? new string[0]) {
        try {
          Dictionary<string, object> c = js.DeserializeObject(s) as Dictionary<string, object>;
          if (c != null && !keep.Any(o => js.Serialize(o) == js.Serialize(c))) keep.Add(c);
        } catch (Exception) { }
      }
      root["startupConfigs"] = keep.ToArray();
      Write(root);
    }

    // two-space indented JSON (the serializer writes it on one line)
    static string Pretty(string json) {
      StringBuilder sb = new StringBuilder();
      int depth = 0;
      bool inStr = false;
      for (int i = 0; i < json.Length; i++) {
        char ch = json[i];
        if (inStr) {
          sb.Append(ch);
          if (ch == '\\' && i + 1 < json.Length) { sb.Append(json[++i]); continue; }
          if (ch == '"') inStr = false;
          continue;
        }
        switch (ch) {
          case '"': inStr = true; sb.Append(ch); break;
          case '{':
          case '[':
            sb.Append(ch);
            if (i + 1 < json.Length && (json[i + 1] == '}' || json[i + 1] == ']')) { sb.Append(json[++i]); break; }
            depth++;
            sb.Append('\n').Append(new string(' ', depth * 2));
            break;
          case '}':
          case ']':
            depth--;
            sb.Append('\n').Append(new string(' ', depth * 2)).Append(ch);
            break;
          case ',': sb.Append(",\n").Append(new string(' ', depth * 2)); break;
          case ':': sb.Append(": "); break;
          default: sb.Append(ch); break;
        }
      }
      return sb.ToString();
    }
  }

  /* ---------- Windows' apps list, the Start menu, sign-in ---------- */
  static class Registration {
    public static void Add(string version, string uninstallerExe, bool installedZebar, bool addedRun, List<string> removedStarter) {
      using (RegistryKey k = Registry.CurrentUser.CreateSubKey(P.UninstallKey)) {
        k.SetValue("DisplayName", "Pane Killer");
        k.SetValue("DisplayVersion", version);
        k.SetValue("Publisher", "Farhamfz3");
        k.SetValue("DisplayIcon", uninstallerExe + ",0");
        k.SetValue("UninstallString", "\"" + uninstallerExe + "\" /uninstall");
        k.SetValue("InstallLocation", P.Pack);
        k.SetValue("URLInfoAbout", "https://github.com/" + P.Repo);
        k.SetValue("HelpLink", "https://github.com/" + P.Repo + "/issues");
        k.SetValue("NoModify", 1, RegistryValueKind.DWord);
        k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        k.SetValue("EstimatedSize", (int)(FolderSize(P.Pack) / 1024), RegistryValueKind.DWord);
        // what to undo when uninstalling (kept from earlier installs)
        if (installedZebar) k.SetValue("InstalledZebar", 1, RegistryValueKind.DWord);
        if (addedRun) k.SetValue("AddedRun", 1, RegistryValueKind.DWord);
        if (removedStarter != null && removedStarter.Count > 0) {
          List<string> all = new List<string>(Get("RemovedStartup") as string[] ?? new string[0]);
          foreach (string s in removedStarter) if (!all.Contains(s)) all.Add(s);
          k.SetValue("RemovedStartup", all.ToArray(), RegistryValueKind.MultiString);
        }
      }
    }
    public static object Get(string name) {
      using (RegistryKey k = Registry.CurrentUser.OpenSubKey(P.UninstallKey))
        return k == null ? null : k.GetValue(name);
    }
    public static void Remove() {
      try { Registry.CurrentUser.DeleteSubKeyTree(P.UninstallKey, false); } catch (Exception) { }
    }
    static long FolderSize(string dir) {
      try { return new DirectoryInfo(dir).GetFiles("*", SearchOption.AllDirectories).Sum(f => f.Length); } catch (Exception) { return 0; }
    }

    public static void AddRun(string zebarExe) {
      using (RegistryKey k = Registry.CurrentUser.CreateSubKey(P.RunKey)) k.SetValue(P.RunName, "\"" + zebarExe + "\"");
    }
    public static bool HasRun() {
      using (RegistryKey k = Registry.CurrentUser.OpenSubKey(P.RunKey)) return k != null && k.GetValue(P.RunName) != null;
    }
    public static void RemoveRun() {
      using (RegistryKey k = Registry.CurrentUser.OpenSubKey(P.RunKey, true)) if (k != null) k.DeleteValue(P.RunName, false);
      using (RegistryKey k = Registry.CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run", true)) if (k != null) k.DeleteValue(P.RunName, false);
    }

    // Start menu: "Pane Killer" starts Zebar (if you've quit it)
    public static void AddShortcut(string zebarExe, string iconExe) {
      Type t = Type.GetTypeFromProgID("WScript.Shell");
      object sh = Activator.CreateInstance(t);
      try {
        object lnk = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { P.Shortcut });
        Type lt = lnk.GetType();
        lt.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { zebarExe });
        lt.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { Path.GetDirectoryName(zebarExe) });
        lt.InvokeMember("Description", BindingFlags.SetProperty, null, lnk, new object[] { "Starts Pane Killer (through Zebar)" });
        lt.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { iconExe + ",0" });
        lt.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, null);
        Marshal.FinalReleaseComObject(lnk);
      } finally { Marshal.FinalReleaseComObject(sh); }
    }
  }

  /* ---------- the window ---------- */
  class Step {
    public string Text, Detail = "";
    public int State; // 0 waiting, 1 working, 2 done, 3 failed, 4 skipped
    public Step(string text) { Text = text; }
  }

  class SetupForm : Form {
    static readonly Color Bg = Color.FromArgb(11, 11, 11);
    static readonly Color Fg = Color.FromArgb(242, 242, 242);
    static readonly Color Dim = Color.FromArgb(140, 140, 140);
    static readonly Color Line = Color.FromArgb(48, 48, 48);
    static readonly Color Bad = Color.FromArgb(255, 107, 107);

    readonly bool uninstallMode;
    Label brand, title, body, note;
    Panel bar;
    double barValue = -1;
    Button primary, secondary, third;
    CheckBox optZebar, optData;
    List<Step> steps = new List<Step>();
    System.Windows.Forms.Timer spin;
    int spinFrame;

    // what's on this PC / on GitHub (found when the window opens)
    ZebarInfo zebar;
    string installedVersion;
    Asset latest;
    string localZip, findError;
    bool done;

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

    public SetupForm(bool uninstall) {
      uninstallMode = uninstall;
      SuspendLayout();
      AutoScaleDimensions = new SizeF(96F, 96F);
      AutoScaleMode = AutoScaleMode.Dpi;
      Text = "Pane Killer Setup";
      ClientSize = new Size(640, 440);
      FormBorderStyle = FormBorderStyle.FixedSingle;
      MaximizeBox = false;
      StartPosition = FormStartPosition.CenterScreen;
      BackColor = Bg;
      ForeColor = Fg;
      Font = new Font("Consolas", 10F);
      try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }

      brand = new Label { Text = "PANE KILLER  /  SETUP", ForeColor = Dim, Font = new Font("Consolas", 8.5F), AutoSize = true, Location = new Point(32, 26) };
      title = new Label { Text = "Getting ready\u2026", Font = new Font("Consolas", 19F, FontStyle.Bold), AutoSize = false, Location = new Point(30, 50), Size = new Size(580, 40) };
      body = new Label { Text = "", AutoSize = false, Location = new Point(32, 104), Size = new Size(576, 216), ForeColor = Fg };
      bar = new Panel { Location = new Point(32, 330), Size = new Size(576, 6), Visible = false };
      bar.Paint += (s, e) => {
        e.Graphics.Clear(Line);
        if (barValue >= 0) using (SolidBrush b = new SolidBrush(Fg)) e.Graphics.FillRectangle(b, 0, 0, (int)(bar.Width * Math.Min(1, barValue)), bar.Height);
      };
      note = new Label { Text = "", AutoSize = false, Location = new Point(32, 342), Size = new Size(576, 34), ForeColor = Dim, Font = new Font("Consolas", 8.5F) };
      primary = MakeButton(true);
      secondary = MakeButton(false);
      third = MakeButton(false);
      primary.Location = new Point(478, 386);
      secondary.Location = new Point(338, 386);
      third.Location = new Point(32, 386);
      optZebar = MakeCheck("Also uninstall Zebar", new Point(32, 250));
      optData = MakeCheck("Also delete my Pane Killer data (dock pins, clipboard history, logs)", new Point(32, 278));
      Controls.AddRange(new Control[] { brand, title, body, bar, note, primary, secondary, third, optZebar, optData });
      // (above the text, which is opaque)
      optZebar.BringToFront();
      optData.BringToFront();
      ResumeLayout(false);

      spin = new System.Windows.Forms.Timer { Interval = 120 };
      spin.Tick += (s, e) => { spinFrame++; if (steps.Any(x => x.State == 1)) ShowSteps(); };
      primary.Click += (s, e) => OnButton(primary);
      secondary.Click += (s, e) => OnButton(secondary);
      third.Click += (s, e) => OnButton(third);
      FormClosing += (s, e) => {
        if (working) { e.Cancel = true; note.Text = "Please wait until Setup finishes this step."; }
      };
      Buttons(null, null, null);
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      // the dark title bar (Windows 10 2004 and later)
      try { int on = 1; DwmSetWindowAttribute(Handle, 20, ref on, 4); } catch (Exception) { }
    }

    protected override void OnShown(EventArgs e) {
      base.OnShown(e);
      Activate();
      Work(Look, null);
    }

    Button MakeButton(bool main) {
      Button b = new Button();
      b.FlatStyle = FlatStyle.Flat;
      b.FlatAppearance.BorderColor = Fg;
      b.FlatAppearance.BorderSize = 1;
      b.FlatAppearance.MouseOverBackColor = main ? Color.FromArgb(205, 205, 205) : Color.FromArgb(38, 38, 38);
      b.FlatAppearance.MouseDownBackColor = main ? Color.FromArgb(170, 170, 170) : Color.FromArgb(60, 60, 60);
      b.BackColor = main ? Fg : Bg;
      b.ForeColor = main ? Bg : Fg;
      b.UseVisualStyleBackColor = false;
      b.Size = new Size(130, 34);
      b.Cursor = Cursors.Hand;
      return b;
    }
    CheckBox MakeCheck(string text, Point at) {
      CheckBox c = new CheckBox { Text = text, AutoSize = true, Location = at, ForeColor = Fg, FlatStyle = FlatStyle.Flat, Visible = false };
      c.FlatAppearance.BorderColor = Fg;
      c.FlatAppearance.CheckedBackColor = Bg;
      return c;
    }
    void Buttons(string p, string s, string t) {
      primary.Text = p ?? ""; primary.Visible = p != null;
      secondary.Text = s ?? ""; secondary.Visible = s != null;
      third.Text = t ?? ""; third.Visible = t != null;
      if (p != null) AcceptButton = primary;
    }
    void Ui(Action a) {
      if (IsDisposed) return;
      if (InvokeRequired) { try { BeginInvoke(a); } catch (Exception) { } }
      else a();
    }

    /* ---- running a job off the window's thread ---- */
    bool working;
    void Work(Action job, Action after) {
      working = true;
      Thread t = new Thread(() => {
        Exception err = null;
        try { job(); } catch (Exception e) { err = e; Log.Write("failed: " + e); }
        Ui(() => {
          working = false;
          if (err != null) Failed(err.Message);
          else if (after != null) after();
        });
      });
      t.IsBackground = true;
      t.SetApartmentState(ApartmentState.STA);
      t.Start();
    }

    /* ---- the steps list ---- */
    void ShowSteps() {
      StringBuilder sb = new StringBuilder();
      string[] dots = { "[.  ]", "[.. ]", "[...]", "[ ..]", "[  .]", "[   ]" };
      foreach (Step st in steps) {
        string mark = st.State == 0 ? "[   ]" : st.State == 1 ? dots[spinFrame % dots.Length] : st.State == 2 ? "[ok ]" : st.State == 3 ? "[ x ]" : "[ - ]";
        sb.Append(mark).Append("  ").Append(st.Text);
        if (st.Detail.Length > 0) sb.Append("  ").Append(st.Detail);
        sb.Append("\n");
      }
      body.Text = sb.ToString();
    }
    Step Begin(Step st) {
      Ui(() => {
        st.State = 1;
        barValue = -1; bar.Visible = false;
        ShowSteps();
        spin.Start();
      });
      Log.Write("step: " + st.Text);
      return st;
    }
    void Finish(Step st, string detail) {
      Ui(() => {
        st.State = 2; st.Detail = detail ?? "";
        bar.Visible = false;
        ShowSteps();
      });
    }
    void Progress(Step st, double v) {
      Ui(() => {
        barValue = v; bar.Visible = true; bar.Invalidate();
        st.Detail = Math.Round(v * 100) + "%";
      });
    }

    void Failed(string msg) {
      spin.Stop();
      foreach (Step st in steps) if (st.State == 1) st.State = 3;
      if (steps.Count > 0) ShowSteps();
      title.Text = "That didn\u2019t work";
      body.Text = (steps.Count > 0 ? body.Text + "\n" : "") + msg;
      body.ForeColor = Fg;
      bar.Visible = false;
      note.Text = "Details are in " + Log.File;
      Buttons("Try again", "Close", null);
      retry = true;
    }
    bool retry;

    /* ---- buttons ---- */
    void OnButton(Button b) {
      string label = b.Text;
      if (label == "Close" || label == "Cancel") { Close(); return; }
      if (label == "Try again") {
        retry = false;
        body.ForeColor = Fg;
        note.Text = "";
        if (uninstallMode || page == "uninstall") ShowUninstall();
        else { title.Text = "Getting ready\u2026"; body.Text = ""; Buttons(null, null, null); Work(Look, null); }
        return;
      }
      if (label == "Install" || label == "Update" || label == "Repair") { StartInstall(); return; }
      if (label == "Uninstall\u2026") { ShowUninstall(); return; }
      if (label == "Uninstall") { StartUninstall(); return; }
      if (label == "Back") { page = ""; Welcome(); return; }
    }
    string page = "";

    /* ---- 1. what's here, what's on GitHub ---- */
    void Look() {
      zebar = Sys.FindZebar();
      installedVersion = Sys.InstalledPackVersion();
      Log.Write("zebar: " + (zebar.Exe ?? "none") + " " + (zebar.Version ?? "") + "; pane killer: " + (installedVersion ?? "none"));
      if (uninstallMode) { Ui(ShowUninstall); return; }
      // a release zip next to Setup.exe (no download needed)
      try {
        FileInfo z = new DirectoryInfo(Application.StartupPath).GetFiles("PaneKiller-*.zip")
          .Where(f => Regex.IsMatch(f.Name, "^PaneKiller-[0-9.]+\\.zip$", RegexOptions.IgnoreCase))
          .OrderByDescending(f => f.LastWriteTimeUtc).FirstOrDefault();
        if (z != null) localZip = z.FullName;
      } catch (Exception) { }
      findError = null;
      if (localZip == null) {
        try { latest = Net.LatestPaneKiller(); }
        catch (Exception e) { findError = e.Message; }
      }
      Ui(Welcome);
    }

    string NewVersion() {
      if (localZip != null) return Regex.Match(Path.GetFileName(localZip), "[0-9]+(\\.[0-9]+)+").Value;
      return latest != null ? latest.Version : null;
    }
    bool NeedZebar() { return zebar == null || zebar.Exe == null || Sys.CompareVersions(zebar.Version, P.ZebarVersion) < 0; }

    void Welcome() {
      optZebar.Visible = optData.Visible = false;
      string v = NewVersion();
      if (v == null) {
        title.Text = "Can\u2019t find Pane Killer";
        body.Text = "Setup downloads Pane Killer from GitHub, and that didn\u2019t work:\n\n" + findError +
          "\n\nYou can also put a PaneKiller-<version>.zip from the releases page next to Setup.exe and open Setup again.";
        Buttons("Try again", "Close", installedVersion != null ? "Uninstall\u2026" : null);
        return;
      }
      bool installed = installedVersion != null;
      int cmp = installed ? Sys.CompareVersions(v, installedVersion) : 1;
      title.Text = !installed ? "Install Pane Killer " + v : cmp > 0 ? "Update Pane Killer to " + v : "Pane Killer " + installedVersion + " is installed";
      StringBuilder sb = new StringBuilder();
      sb.Append(installed ? "" : "A retro black-and-white desktop for Windows: a top bar, a dock, a fast search and notifications, in place of the taskbar.\n\n");
      sb.Append("Setup will:\n");
      if (NeedZebar())
        sb.Append(" - install Zebar " + P.ZebarVersion + ", which Pane Killer runs on" + (zebar != null && zebar.Exe != null ? " (you have " + zebar.Version + ")" : "") + ". Windows will ask for permission.\n");
      else sb.Append(" - use the Zebar you have (" + zebar.Version + ")\n");
      if (Sys.ZebarRunning()) sb.Append(" - close Zebar while it works, and start it again after\n");
      sb.Append(" - " + (installed ? (cmp > 0 ? "update Pane Killer " + installedVersion + " to " + v : "put Pane Killer\u2019s files back the way they should be") : "put Pane Killer " + v + " in your user folder") + "\n");
      sb.Append(" - make Pane Killer start when you sign in\n");
      sb.Append(" - add it to the Start menu and to Settings \u203a Apps (to uninstall)\n");
      body.Text = sb.ToString();
      note.Text = installed ? "Your settings are kept." : "Pane Killer hides the Windows taskbar while it runs. Quit any time from its power menu (top right).";
      Buttons(!installed ? "Install" : cmp > 0 ? "Update" : "Repair", "Cancel", installed ? "Uninstall\u2026" : null);
    }

    /* ---- 2. installing ---- */
    void StartInstall() {
      steps.Clear();
      bool needZebar = NeedZebar();
      bool running = Sys.ZebarRunning();
      string v = NewVersion();
      Step sClose = running ? new Step("Close Zebar") : null;
      Step sZebarDl = needZebar ? new Step("Download Zebar " + P.ZebarVersion) : null;
      Step sZebar = needZebar ? new Step("Install Zebar " + P.ZebarVersion) : null;
      Step sPkDl = localZip == null ? new Step("Download Pane Killer " + v) : null;
      Step sPk = new Step("Install Pane Killer " + v);
      Step sStart = new Step("Make Pane Killer start with Zebar");
      Step sReg = new Step("Add to the Start menu and Settings \u203a Apps");
      Step sRun = new Step("Start Pane Killer");
      foreach (Step st in new Step[] { sClose, sZebarDl, sZebar, sPkDl, sPk, sStart, sReg, sRun }) if (st != null) steps.Add(st);
      title.Text = "Installing\u2026";
      note.Text = "";
      Buttons(null, null, null);
      ShowSteps();
      string tmp = Path.Combine(Path.GetTempPath(), "PaneKiller-setup");

      Work(() => {
        Directory.CreateDirectory(tmp);
        bool installedZebar = false;
        if (sClose != null) { Begin(sClose); Sys.CloseZebar(); Finish(sClose, ""); }

        if (needZebar) {
          Begin(sZebarDl);
          Asset msi = Net.ZebarMsi();
          string msiPath = Path.Combine(tmp, msi.Name);
          Net.Download(msi, msiPath, p => Progress(sZebarDl, p));
          Finish(sZebarDl, "");
          Begin(sZebar);
          Ui(() => { sZebar.Detail = "(say yes to Windows\u2019 prompt)"; ShowSteps(); });
          int code;
          try { code = Sys.Run("msiexec.exe", "/i \"" + msiPath + "\" /passive /norestart", false, true, false); }
          catch (Win32Exception) { code = 1602; }
          Log.Write("msiexec: " + code);
          if (code == 1602 || code == 1223) throw new Exception("Zebar wasn\u2019t installed: Windows\u2019 permission prompt was declined (or closed). Pane Killer needs Zebar. Try again, and click Yes when Windows asks.");
          if (code != 0 && code != 3010) throw new Exception("Zebar\u2019s installer stopped with code " + code + ".");
          zebar = Sys.FindZebar();
          if (zebar.Exe == null) throw new Exception("Zebar was installed, but Setup can\u2019t find zebar.exe.");
          installedZebar = true;
          // (the Zebar installer doesn't start it; nothing else to close)
          Finish(sZebar, "");
        }

        string zip = localZip;
        if (zip == null) {
          Begin(sPkDl);
          zip = Path.Combine(tmp, latest.Name);
          Net.Download(latest, zip, p => Progress(sPkDl, p));
          Finish(sPkDl, "");
        }

        Begin(sPk);
        if (Sys.ZebarRunning()) Sys.CloseZebar(); // (started meanwhile)
        InstallFiles(zip, v);
        Finish(sPk, "");

        Begin(sStart);
        List<string> removed = ZebarSettings.AddPaneKiller();
        bool addedRun = false;
        if (!Sys.ZebarStartsAtSignIn()) {
          Registration.AddRun(zebar.Exe);
          addedRun = true;
        } else if (Registration.HasRun() && Sys.AdminTask()) {
          Registration.RemoveRun(); // ("Run as administrator" starts it instead)
        }
        Finish(sStart, removed.Count > 0 ? "(the Zebar starter bar is switched off)" : "");

        Begin(sReg);
        Directory.CreateDirectory(P.Programs);
        string copy = Path.Combine(P.Programs, "Setup.exe");
        if (!string.Equals(Path.GetFullPath(Application.ExecutablePath), Path.GetFullPath(copy), StringComparison.OrdinalIgnoreCase))
          File.Copy(Application.ExecutablePath, copy, true);
        Registration.Add(v, copy, installedZebar, addedRun || Registration.HasRun(), removed);
        try { Registration.AddShortcut(zebar.Exe, copy); } catch (Exception e) { Log.Write("shortcut: " + e.Message); }
        Finish(sReg, "");

        Begin(sRun);
        Sys.StartZebar(zebar.Exe);
        Finish(sRun, "");
        try { Directory.Delete(tmp, true); } catch (Exception) { }
        try {
          Directory.CreateDirectory(Path.Combine(P.Data, "logs"));
          File.Copy(Log.File, Path.Combine(P.Data, "logs\\setup.log"), true);
        } catch (Exception) { }
      }, () => {
        spin.Stop();
        done = true;
        title.Text = installedVersion == null ? "Pane Killer is installed" : "All done";
        body.Text = body.Text + "\nPane Killer is starting. It takes a few seconds" + (installedVersion == null ? " the first time, then the welcome tour opens." : ".");
        note.Text = "To uninstall: Settings \u203a Apps \u203a Installed apps \u203a Pane Killer.";
        Buttons("Close", null, null);
      });
    }

    /* The release's files into the pack folder: the ones its
       release-files.txt lists (replaced), the ones the installed release
       had that this one doesn't (removed). Nothing else is touched. */
    static void InstallFiles(string zip, string version) {
      string tmp = Path.Combine(Path.GetTempPath(), "PaneKiller-setup\\files");
      if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
      ZipFile.ExtractToDirectory(zip, tmp);
      Dictionary<string, object> zp = null;
      try { zp = new JavaScriptSerializer().DeserializeObject(File.ReadAllText(Path.Combine(tmp, "zpack.json"))) as Dictionary<string, object>; } catch (Exception) { }
      if (zp == null || Net.Str(zp, "name") != P.PackName) throw new Exception("That zip isn\u2019t a Pane Killer release.");
      List<string> newList = Sys.ReadList(Path.Combine(tmp, "release-files.txt"));
      if (newList.Count < 5) throw new Exception("That zip is missing its file list (release-files.txt).");
      List<string> oldList = Sys.ReadList(Path.Combine(P.Pack, "release-files.txt"));
      Directory.CreateDirectory(P.Pack);
      foreach (string rel in newList.Concat(new string[] { "release-files.txt" })) {
        string src = Path.Combine(tmp, rel), dst = Path.Combine(P.Pack, rel);
        if (!File.Exists(src)) throw new Exception("The release is missing " + rel + ".");
        Directory.CreateDirectory(Path.GetDirectoryName(dst));
        for (int tries = 0; ; tries++) {
          try { File.Copy(src, dst, true); break; }
          catch (IOException) { if (tries >= 10) throw; Thread.Sleep(500); }
        }
      }
      HashSet<string> keep = new HashSet<string>(newList, StringComparer.OrdinalIgnoreCase);
      foreach (string rel in oldList) {
        if (keep.Contains(rel)) continue;
        string f = Path.Combine(P.Pack, rel);
        try { if (File.Exists(f)) File.Delete(f); RemoveEmptyDirs(Path.GetDirectoryName(f)); } catch (Exception) { }
      }
      Directory.Delete(tmp, true);
      Log.Write("installed " + newList.Count + " files (" + version + ") in " + P.Pack);
    }
    static void RemoveEmptyDirs(string dir) {
      while (dir != null && dir.Length > P.Pack.Length && Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any()) {
        Directory.Delete(dir);
        dir = Path.GetDirectoryName(dir);
      }
    }

    /* ---- 3. uninstalling ---- */
    void ShowUninstall() {
      page = "uninstall";
      title.Text = "Uninstall Pane Killer";
      body.Text = "This closes Pane Killer and removes it: its files, starting at sign-in, the Start menu entry and its administrator parts (if you turned them on). " +
        "The Windows taskbar and Windows\u2019 own notification pop-ups come back the way they were.\n\n" +
        "Your other Zebar widgets aren\u2019t touched.";
      bool weInstalledZebar = Convert.ToInt32(Registration.Get("InstalledZebar") ?? 0) == 1;
      optZebar.Visible = zebar != null && zebar.Exe != null;
      optZebar.Checked = weInstalledZebar;
      optData.Visible = true;
      optData.Checked = false;
      note.Text = "";
      Buttons("Uninstall", uninstallMode ? "Cancel" : "Back", null);
    }

    void StartUninstall() {
      bool removeZebar = optZebar.Visible && optZebar.Checked;
      bool removeData = optData.Checked;
      optZebar.Visible = optData.Visible = false;
      steps.Clear();
      bool adminParts = Sys.AdminTask() || Sys.TaskExists("\\PaneKiller\\Win key") || Directory.Exists(Path.Combine(Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PaneKiller"));
      Step sClose = new Step("Close Pane Killer");
      Step sAdmin = adminParts ? new Step("Remove the administrator parts") : null;
      Step sStart = new Step("Stop Pane Killer starting with Zebar");
      Step sFiles = new Step("Remove Pane Killer\u2019s files");
      Step sData = removeData ? new Step("Delete your Pane Killer data") : null;
      Step sZebar = removeZebar ? new Step("Uninstall Zebar") : null;
      Step sReg = new Step("Remove from the Start menu and Settings \u203a Apps");
      foreach (Step st in new Step[] { sClose, sAdmin, sStart, sFiles, sData, sZebar, sReg }) if (st != null) steps.Add(st);
      title.Text = "Uninstalling\u2026";
      note.Text = "";
      Buttons(null, null, null);
      ShowSteps();
      List<string> warnings = new List<string>();

      Work(() => {
        Begin(sClose);
        if (Sys.ZebarRunning()) Sys.CloseZebar(); else Sys.Tidy();
        Finish(sClose, "");

        if (sAdmin != null) {
          Begin(sAdmin);
          Ui(() => { sAdmin.Detail = "(say yes to Windows\u2019 prompt)"; ShowSteps(); });
          if (!RemoveAdminParts(!removeZebar)) {
            warnings.Add("The administrator parts are still there (Windows\u2019 prompt was declined). They\u2019re harmless without Pane Killer; to remove them, run Setup again.");
            Ui(() => { sAdmin.State = 4; sAdmin.Detail = "(skipped)"; ShowSteps(); });
          } else Finish(sAdmin, "");
        }

        Begin(sStart);
        string[] putBack = Registration.Get("RemovedStartup") as string[];
        try { ZebarSettings.RemovePaneKiller(putBack); } catch (Exception e) { warnings.Add(e.Message); }
        if (Convert.ToInt32(Registration.Get("AddedRun") ?? 0) == 1 || removeZebar) Registration.RemoveRun();
        try { if (File.Exists(P.Shortcut)) File.Delete(P.Shortcut); } catch (Exception) { }
        Finish(sStart, "");

        Begin(sFiles);
        RemoveFiles();
        try {
          // Pane Killer's own app id (its test notification) and its pop-up setting
          Registry.CurrentUser.DeleteSubKeyTree("Software\\Classes\\AppUserModelId\\PaneKiller", false);
          Registry.CurrentUser.DeleteSubKeyTree("Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\PaneKiller", false);
        } catch (Exception) { }
        Finish(sFiles, "");

        if (sData != null) {
          Begin(sData);
          try { if (Directory.Exists(P.Data)) Directory.Delete(P.Data, true); }
          catch (Exception e) { warnings.Add("Some of Pane Killer\u2019s data couldn\u2019t be deleted (" + e.Message + "). It\u2019s in " + P.Data + "."); }
          Finish(sData, "");
        }

        if (sZebar != null) {
          Begin(sZebar);
          ZebarInfo z = Sys.FindZebar();
          if (z.ProductCode != null) {
            Ui(() => { sZebar.Detail = "(say yes to Windows\u2019 prompt)"; ShowSteps(); });
            int code;
            try { code = Sys.Run("msiexec.exe", "/x " + z.ProductCode + " /passive /norestart", false, true, false); }
            catch (Win32Exception) { code = 1602; }
            Log.Write("msiexec /x: " + code);
            if (code != 0 && code != 3010) warnings.Add("Zebar wasn\u2019t uninstalled (" + (code == 1602 ? "Windows\u2019 prompt was declined" : "code " + code) + "). You can remove it in Settings \u203a Apps.");
          } else warnings.Add("Setup couldn\u2019t find Zebar\u2019s uninstaller. You can remove it in Settings \u203a Apps.");
          Finish(sZebar, "");
        }

        Begin(sReg);
        Registration.Remove();
        Finish(sReg, "");
      }, () => {
        spin.Stop();
        done = true;
        title.Text = "Pane Killer is uninstalled";
        body.Text = body.Text + "\nThe Windows taskbar is back." + (warnings.Count > 0 ? "\n\n" + string.Join("\n", warnings) : "");
        note.Text = "Thanks for trying it. Feedback is always welcome on GitHub (github.com/" + P.Repo + ").";
        Buttons("Close", null, null);
        FormClosed += (s, e) => DeleteSelfLater();
      });
    }

    /* "Run as administrator" (its sign-in task), the Windows key helper
       (its task and %ProgramFiles%\PaneKiller), and, if Zebar stays, the
       other ways Zebar started that "Run as administrator" switched off. One
       Windows prompt. */
    static bool RemoveAdminParts(bool reenableZebar) {
      string marker = Path.Combine(P.Data, "admin-mode.json").Replace("'", "''");
      string script =
        "$ErrorActionPreference = 'SilentlyContinue'\n" +
        "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*PaneKiller\\winkey.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }\n" +
        "Unregister-ScheduledTask -TaskPath '\\PaneKiller\\' -TaskName 'Win key' -Confirm:$false\n" +
        "Unregister-ScheduledTask -TaskPath '\\PaneKiller\\' -TaskName 'Pane Killer' -Confirm:$false\n" +
        "try { $s = New-Object -ComObject Schedule.Service; $s.Connect(); $s.GetFolder('\\').DeleteFolder('PaneKiller', 0) } catch {}\n" +
        "Remove-Item -LiteralPath (Join-Path $env:ProgramFiles 'PaneKiller') -Recurse -Force\n" +
        (reenableZebar ?
        "$m = $null; try { $m = Get-Content -LiteralPath '" + marker + "' -Raw | ConvertFrom-Json } catch {}\n" +
        "if ($m) {\n" +
        "  foreach ($e in @($m.entries)) { if ($e -and $e.name) { if (-not (Test-Path $e.approved)) { $null = New-Item -Path $e.approved -Force }; Set-ItemProperty -Path $e.approved -Name $e.name -Value ([byte[]](2,0,0,0,0,0,0,0,0,0,0,0)) -Type Binary } }\n" +
        "  if ($m.fastStart) { $t = Get-ScheduledTask -TaskPath '\\RetroStyle\\' -TaskName 'Zebar fast start'; if ($t) { $null = Enable-ScheduledTask -InputObject $t } }\n" +
        "}\n" : "") +
        "Remove-Item -LiteralPath '" + marker + "' -Force\n";
      string enc = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
      try {
        Sys.Run("powershell.exe", "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand " + enc, true, true);
        return true;
      } catch (Win32Exception) { return false; }
    }

    // only what Pane Killer's releases put there (release-files.txt), then
    // the folder if that leaves it empty
    static void RemoveFiles() {
      string list = Path.Combine(P.Pack, "release-files.txt");
      foreach (string rel in Sys.ReadList(list)) {
        string f = Path.Combine(P.Pack, rel);
        try { if (File.Exists(f)) File.Delete(f); RemoveEmptyDirs(Path.GetDirectoryName(f)); } catch (Exception e) { Log.Write("remove " + rel + ": " + e.Message); }
      }
      try { if (File.Exists(list)) File.Delete(list); } catch (Exception) { }
      try {
        if (Directory.Exists(P.Pack) && !Directory.EnumerateFiles(P.Pack, "*", SearchOption.AllDirectories).Any()) Directory.Delete(P.Pack, true);
      } catch (Exception) { }
    }

    // the copy of Setup.exe in Programs\Pane Killer, once this window is gone
    static void DeleteSelfLater() {
      try {
        string dir = P.Programs;
        if (!Directory.Exists(dir)) return;
        ProcessStartInfo si = new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & rmdir /s /q \"" + dir + "\"");
        si.CreateNoWindow = true;
        si.UseShellExecute = false;
        si.WindowStyle = ProcessWindowStyle.Hidden;
        Process.Start(si);
      } catch (Exception) { }
    }
  }
}
