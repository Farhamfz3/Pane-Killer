using System;
using System.Collections.Generic;
using System.Drawing;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Text.RegularExpressions;
using System.Xml;

namespace RetroBar {
  public class Req {
    public string Body;
    public TcpClient Client;
  }

  public static class Server {
    public static ConcurrentQueue<Req> Queue = new ConcurrentQueue<Req>();
    // set whenever a request is queued, so PowerShell can sleep until then
    public static readonly AutoResetEvent Wake = new AutoResetEvent(false);
    static TcpListener listener;
    static string token;
    static string windowTitle;
    public static string Title { get { return windowTitle; } }

    public static int Start(string tok, string title) {
      token = tok;
      windowTitle = title;
      listener = new TcpListener(IPAddress.Loopback, 0);
      listener.Start();
      Thread t = new Thread(AcceptLoop);
      t.IsBackground = true;
      t.Start();
      return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    static void AcceptLoop() {
      while (true) {
        try {
          TcpClient c = listener.AcceptTcpClient();
          Thread t = new Thread(() => Handle(c));
          t.IsBackground = true;
          t.Start();
        } catch (Exception) {
          Thread.Sleep(100);
        }
      }
    }

    static string ReadLine(Stream s) {
      StringBuilder sb = new StringBuilder();
      while (true) {
        int b = s.ReadByte();
        if (b < 0) return sb.Length > 0 ? sb.ToString() : null;
        if (b == 10) break;
        if (b != 13) sb.Append((char)b);
      }
      return sb.ToString();
    }

    static void Handle(TcpClient c) {
      try {
        c.ReceiveTimeout = 5000;
        NetworkStream s = c.GetStream();
        string first = ReadLine(s);
        if (first == null) { c.Close(); return; }
        string[] parts = first.Split(' ');
        string method = parts[0];
        string path = parts.Length > 1 ? parts[1] : "";
        int len = 0;
        string range = null;
        string line;
        while (!string.IsNullOrEmpty(line = ReadLine(s))) {
          int i = line.IndexOf(':');
          if (i <= 0) continue;
          string name = line.Substring(0, i).Trim();
          if (name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)) int.TryParse(line.Substring(i + 1).Trim(), out len);
          else if (name.Equals("Range", StringComparison.OrdinalIgnoreCase)) range = line.Substring(i + 1).Trim();
        }
        if (method == "OPTIONS") { Write(c, 204, ""); return; }
        // video previews streamed through here (see MediaProxy)
        string mediaPrefix = "/" + token + "/media/";
        if (method == "GET" && path.StartsWith(mediaPrefix)) {
          // a paused player stops reading; don't hold the thread forever
          c.SendTimeout = 60000;
          try { MediaProxy.Serve(s, path.Substring(mediaPrefix.Length), range); }
          finally { try { c.Close(); } catch (Exception) { } }
          return;
        }
        // a file for feedback (a picture or video from the feedback window),
        // straight to disk: it can be large (see Feedback)
        string uploadPrefix = "/" + token + "/upload";
        if (method == "POST" && path.StartsWith(uploadPrefix)) {
          c.ReceiveTimeout = 30000;
          string up;
          try { up = "{\"path\":" + Json.Q(Feedback.Receive(s, len, path)) + "}"; }
          catch (Exception e) { up = "{\"error\":" + Json.Q(e.Message) + "}"; }
          Write(c, 200, up);
          return;
        }
        if (path.Trim('/') != token) { Write(c, 403, "{\"error\":\"forbidden\"}"); return; }
        byte[] body = new byte[len];
        int got = 0;
        while (got < len) {
          int n = s.Read(body, got, len - got);
          if (n <= 0) break;
          got += n;
        }
        string text = Encoding.UTF8.GetString(body, 0, got);
        // Window clipping is answered right here, so it never waits behind
        // a slow command (e.g. a Bluetooth scan).
        if (text.StartsWith("{\"cmd\":\"region\"")) {
          // (cx, cy, cw, ch: a rectangle to leave out; see Win.SetRegion)
          bool ok = Win.SetRegion(windowTitle, Num(text, "x"), Num(text, "y"), Num(text, "w"), Num(text, "h"), Num(text, "r"),
            Num(text, "cx"), Num(text, "cy"), Num(text, "cw"), Num(text, "ch"));
          Write(c, 200, ok ? "{\"ok\":true}" : "{\"ok\":false}");
          return;
        }
        // and the glass (see Backdrop): it has to keep up with what it's under
        if (text.StartsWith("{\"cmd\":\"backdrop\"")) {
          // (the settings and tour windows have no helper of their own: the
          // main bar's passes their glass on, for under that window only)
          string owner = text.Contains("\"owner\":\"" + SettingsWin.Title + "\"") ? SettingsWin.Title
            : text.Contains("\"owner\":\"" + SettingsWin.TourTitle + "\"") ? SettingsWin.TourTitle
            : text.Contains("\"owner\":\"" + SettingsWin.FeedbackTitle + "\"") ? SettingsWin.FeedbackTitle
            : windowTitle;
          if (text.Contains("\"off\":true")) Backdrop.Off(owner);
          else {
            Match gm = Regex.Match(text, "\"g\":\"([^\"]*)\"");
            if (gm.Success) Backdrop.FromWire(owner, gm.Groups[1].Value);
          }
          Write(c, 200, "{\"ok\":true}");
          return;
        }
        // and putting this widget's window right under another one (the
        // notification sheet slides down from behind the top bar)
        if (text.StartsWith("{\"cmd\":\"below\"")) {
          Match bm = Regex.Match(text, "\"title\":\"(retro-bar-[a-z0-9]+)\"");
          bool ok = bm.Success && Win.PlaceBelow(windowTitle, bm.Groups[1].Value);
          Write(c, 200, ok ? "{\"ok\":true}" : "{\"ok\":false}");
          return;
        }
        // and Free Download Manager's downloads (top bar's pill)
        if (text.StartsWith("{\"cmd\":\"fdm\"")) {
          string res;
          try {
            Match om = Regex.Match(text, "\"op\":\"([a-z]+)\"");
            string op = om.Success ? om.Groups[1].Value : "poll";
            Func<string, string> str = k => { Match m2 = Regex.Match(text, "\"" + k + "\":\"((?:[^\"\\\\]|\\\\.)*)\""); return m2.Success ? Regex.Unescape(m2.Groups[1].Value) : ""; };
            bool chrome = text.Contains("\"src\":\"chrome\"");
            if (op == "reveal") {
              // (not "path": that's the request's own, further up)
              string file = str("path");
              bool ok;
              if (file.Length > 0 && (File.Exists(file) || Directory.Exists(file))) ok = Win.OpenFileLocation(file);
              else if (chrome) {
                string dir = file.Length > 0 ? Path.GetDirectoryName(file) : null;
                ok = !string.IsNullOrEmpty(dir) && Directory.Exists(dir);
                if (ok) Front.OpenFolder(dir, null); else ok = ChromeDls.OpenPage();
              } else {
                Match im = Regex.Match(text, "\"id\":(\\d+)");
                ok = Fdm.Reveal(im.Success ? long.Parse(im.Groups[1].Value) : 0, str("name"));
              }
              res = ok ? "{\"ok\":true}" : "{\"ok\":false}";
            } else if (op == "open") res = (chrome ? ChromeDls.OpenPage() : Fdm.OpenApp()) ? "{\"ok\":true}" : "{\"ok\":false}";
            else if (op == "hide") {
              if (chrome) ChromeDls.Hide(str("id"));
              else {
                Match im = Regex.Match(text, "\"id\":(\\d+)");
                if (im.Success) Fdm.Hide(long.Parse(im.Groups[1].Value));
              }
              res = "{\"ok\":true}";
            }
            else {
              // FDM's and Chrome's downloads in one list
              res = Fdm.Poll();
              string more = "";
              try { more = ChromeDls.Items(); } catch (Exception e) { Pulse.Say("LOG:Chrome downloads: " + e.Message); }
              if (more.Length > 0 && res.EndsWith("]}")) {
                bool empty = res.EndsWith("[]}");
                res = res.Substring(0, res.Length - 2) + (empty ? "" : ",") + more + "]}";
              }
            }
          } catch (Exception e) { res = "{\"error\":" + Json.Q(e.GetType().Name + ": " + e.Message) + ",\"items\":[]}"; }
          Write(c, 200, res);
          return;
        }
        // and the timer's ring (top bar)
        if (text.StartsWith("{\"cmd\":\"chime\"")) {
          if (text.Contains("\"stop\":true")) Chime.Stop(); else Chime.Play(Num(text, "times"));
          Write(c, 200, "{\"ok\":true}");
          return;
        }
        // idle screen dimmer (top bar & settings preview)
        if (text.StartsWith("{\"cmd\":\"dimmer\"")) {
          try {
            if (text.Contains("\"preview\":true")) {
              Dimmer.Preview(Num(text, "amount"), text.Contains("\"blur\":true"), Num(text, "blurAmount"));
            } else {
              Dimmer.Configure(
                text.Contains("\"on\":true"),
                Num(text, "after"),
                Num(text, "amount"),
                text.Contains("\"blur\":true"),
                Num(text, "blurAmount"),
                !text.Contains("\"skipFs\":false")
              );
            }
            Write(c, 200, "{\"ok\":true}");
          } catch (Exception e) {
            Write(c, 200, "{\"ok\":false,\"error\":" + Json.Q(e.Message) + "}");
          }
          return;
        }
        // and clipboard history (search): reading the list never waits
        if (text.StartsWith("{\"cmd\":\"clip\"")) {
          string res;
          try { res = ClipHistory.Handle(text); } catch (Exception e) { res = "{\"ok\":false,\"error\":" + Json.Q(e.Message) + "}"; }
          Write(c, 200, res);
          return;
        }
        // and moving the settings window while it's dragged
        if (text.StartsWith("{\"cmd\":\"settingswin\"")) {
          Match dm = Regex.Match(text, "\"do\":\"([a-z]+)\"");
          // (which window: the settings window unless it's the tour)
          string which = text.Contains("\"win\":\"tour\"") ? SettingsWin.TourTitle : text.Contains("\"win\":\"feedback\"") ? SettingsWin.FeedbackTitle : SettingsWin.Title;
          bool ok = dm.Success && SettingsWin.Do(dm.Groups[1].Value, Num(text, "dx"), Num(text, "dy"), which);
          Write(c, 200, ok ? "{\"ok\":true}" : "{\"ok\":false}");
          return;
        }
        // so is the search taking and giving back the keyboard
        if (text.StartsWith("{\"cmd\":\"focusself\"")) {
          Write(c, 200, SearchFocus.FocusSelf(text.Contains("\"keep\":true")));
          return;
        }
        if (text.StartsWith("{\"cmd\":\"restorefocus\"")) {
          Write(c, 200, SearchFocus.Restore());
          return;
        }
        // Dock / bar hot paths: answered directly in C# so clicks, window
        // lists, hover regions and icons never queue behind slow PowerShell
        // commands (like SetAutoHide or Recycle Bin queries).
        if (text.StartsWith("{\"cmd\":\"dockspan\"")) {
          Pulse.SetDock(Num(text, "bl"), Num(text, "br"), Num(text, "nl"), Num(text, "nr"), Num(text, "nt"));
          Write(c, 200, "{\"ok\":true}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"barspan\"")) {
          Pulse.SetTop(Num(text, "l"), Num(text, "r"));
          int near = Num(text, "near");
          if (near > 0) Pulse.SetBarNear(near);
          Write(c, 200, "{\"ok\":true}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"cursor\"")) {
          System.Drawing.Point cp = System.Windows.Forms.Cursor.Position;
          Write(c, 200, "{\"x\":" + cp.X + ",\"y\":" + cp.Y + "}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"wins\"")) {
          Write(c, 200, Win.WindowsJson());
          return;
        }
        if (text.StartsWith("{\"cmd\":\"icon\"")) {
          string ico = Win.IconSta(Str(text, "path"), Num(text, "size"));
          Write(c, 200, "{\"icon\":" + Json.Q(ico) + "}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"bin\"")) {
          Write(c, 200, "{\"items\":" + Win.BinCount().ToString(CultureInfo.InvariantCulture) + "}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"activate\"")) {
          Write(c, 200, Win.ActivateJson(Num64(text, "hwnd")));
          return;
        }
        if (text.StartsWith("{\"cmd\":\"minimize\"")) {
          Win.Minimize(Num64(text, "hwnd"));
          Write(c, 200, "{\"ok\":true}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"closewin\"")) {
          Win.Close(Num64(text, "hwnd"));
          Write(c, 200, "{\"ok\":true}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"launch\"")) {
          string err = Win.Launch(Str(text, "path"));
          Write(c, 200, "{\"ok\":" + (string.IsNullOrEmpty(err) ? "true" : "false") + ",\"error\":" + Json.Q(err) + "}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"corner\"")) {
          DesktopCorner.Set(!text.Contains("\"on\":false"), Str(text, "color"));
          Write(c, 200, "{\"ok\":true}");
          return;
        }
        if (text.StartsWith("{\"cmd\":\"thumbs\"")) {
          // Only fast-path clearing thumbnails (empty list); non-empty falls through.
          if (text.Contains("\"items\":[]")) {
            Write(c, 200, "{\"shown\":" + Thumbs.Set(windowTitle, "").ToString(CultureInfo.InvariantCulture) + "}");
            return;
          }
        }
        Req r = new Req();
        r.Body = text;
        r.Client = c;
        Queue.Enqueue(r);
        Wake.Set();
      } catch (Exception) {
        try { c.Close(); } catch (Exception) { }
      }
    }

    static int Num(string json, string key) {
      Match m = Regex.Match(json, "\"" + key + "\":(-?\\d+)");
      return m.Success ? int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) : 0;
    }

    static long Num64(string json, string key) {
      Match m = Regex.Match(json, "\"" + key + "\":(-?\\d+)");
      return m.Success ? long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) : 0L;
    }

    static string Str(string json, string key) {
      Match m = Regex.Match(json, "\"" + key + "\":\"((?:[^\"\\\\]|\\\\.)*)\"");
      if (!m.Success) return "";
      string raw = m.Groups[1].Value;
      if (raw.IndexOf('\\') < 0) return raw;
      StringBuilder sb = new StringBuilder(raw.Length);
      for (int i = 0; i < raw.Length; i++) {
        char ch = raw[i];
        if (ch == '\\' && i + 1 < raw.Length) {
          char nx = raw[++i];
          if (nx == '"' || nx == '\\' || nx == '/') sb.Append(nx);
          else if (nx == 'b') sb.Append('\b');
          else if (nx == 'f') sb.Append('\f');
          else if (nx == 'n') sb.Append('\n');
          else if (nx == 'r') sb.Append('\r');
          else if (nx == 't') sb.Append('\t');
          else if (nx == 'u' && i + 4 < raw.Length) {
            int code;
            if (int.TryParse(raw.Substring(i + 1, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code)) {
              sb.Append((char)code);
              i += 4;
            }
          } else sb.Append(nx);
        } else sb.Append(ch);
      }
      return sb.ToString();
    }

    public static void Respond(Req r, string json) {
      Write(r.Client, 200, json ?? "{}");
    }

    static void Write(TcpClient c, int code, string json) {
      try {
        byte[] body = Encoding.UTF8.GetBytes(json);
        string head = "HTTP/1.1 " + code + " OK\r\n" +
          "Content-Type: application/json\r\n" +
          "Access-Control-Allow-Origin: *\r\n" +
          "Access-Control-Allow-Methods: POST, OPTIONS\r\n" +
          "Access-Control-Allow-Headers: *\r\n" +
          "Access-Control-Allow-Private-Network: true\r\n" +
          "Content-Length: " + body.Length + "\r\n" +
          "Connection: close\r\n\r\n";
        byte[] h = Encoding.ASCII.GetBytes(head);
        NetworkStream s = c.GetStream();
        s.Write(h, 0, h.Length);
        s.Write(body, 0, body.Length);
        s.Flush();
      } catch (Exception) { }
      try { c.Close(); } catch (Exception) { }
    }
  }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumeratorCom { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }

  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    [PreserveSig] int GetAudioSessionControl(IntPtr a, int b, out IntPtr c);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr a, int b, out IntPtr c);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e);
  }

  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
  }

  [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int SetDisplayName(IntPtr a, IntPtr b);
    [PreserveSig] int GetIconPath(IntPtr a);
    [PreserveSig] int SetIconPath(IntPtr a, IntPtr b);
    [PreserveSig] int GetGroupingParam(IntPtr a);
    [PreserveSig] int SetGroupingParam(IntPtr a, IntPtr b);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr a);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr a);
    [PreserveSig] int GetSessionIdentifier(IntPtr a);
    [PreserveSig] int GetSessionInstanceIdentifier(IntPtr a);
    [PreserveSig] int GetProcessId(out uint pid);
    [PreserveSig] int IsSystemSoundsSession();
  }

  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume {
    [PreserveSig] int SetMasterVolume(float level, ref Guid ctx);
    [PreserveSig] int GetMasterVolume(out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  public static class Audio {
    static Dictionary<string, string> iconCache = new Dictionary<string, string>();

    static List<IAudioSessionControl2> Sessions() {
      List<IAudioSessionControl2> list = new List<IAudioSessionControl2>();
      IMMDeviceEnumerator en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      IMMDevice dev;
      if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) return list;
      Guid iid = typeof(IAudioSessionManager2).GUID;
      object o;
      if (dev.Activate(ref iid, 23, IntPtr.Zero, out o) != 0 || o == null) return list;
      IAudioSessionManager2 mgr = (IAudioSessionManager2)o;
      IAudioSessionEnumerator e;
      if (mgr.GetSessionEnumerator(out e) != 0 || e == null) return list;
      int n;
      e.GetCount(out n);
      for (int i = 0; i < n; i++) {
        IAudioSessionControl2 s;
        if (e.GetSession(i, out s) == 0 && s != null) list.Add(s);
      }
      return list;
    }

    static string NameOf(IAudioSessionControl2 s, out string path) {
      path = null;
      if (s.IsSystemSoundsSession() == 0) return "System sounds";
      uint pid;
      s.GetProcessId(out pid);
      try {
        Process p = Process.GetProcessById((int)pid);
        try {
          path = p.MainModule.FileName;
          string d = p.MainModule.FileVersionInfo.FileDescription;
          if (!string.IsNullOrEmpty(d)) return d.Trim();
        } catch (Exception) { }
        return p.ProcessName;
      } catch (Exception) { }
      string dn;
      s.GetDisplayName(out dn);
      return string.IsNullOrEmpty(dn) ? ("App " + pid) : dn;
    }

    static string IconOf(string path) {
      if (path == null) return null;
      string c;
      if (iconCache.TryGetValue(path, out c)) return c;
      c = null;
      try {
        using (System.Drawing.Icon ico = System.Drawing.Icon.ExtractAssociatedIcon(path))
        using (System.Drawing.Bitmap bmp = ico.ToBitmap())
        using (MemoryStream ms = new MemoryStream()) {
          bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
          c = "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
        }
      } catch (Exception) { }
      iconCache[path] = c;
      return c;
    }

    static string Q(string s) {
      if (s == null) return "null";
      StringBuilder sb = new StringBuilder("\"");
      foreach (char ch in s) {
        if (ch == '"') sb.Append("\\\"");
        else if (ch == '\\') sb.Append("\\\\");
        else if (ch < ' ') sb.Append("\\u").Append(((int)ch).ToString("x4"));
        else sb.Append(ch);
      }
      return sb.Append('"').ToString();
    }

    public static string ListJson() {
      List<string> order = new List<string>();
      Dictionary<string, string> rows = new Dictionary<string, string>();
      foreach (IAudioSessionControl2 s in Sessions()) {
        int state;
        s.GetState(out state);
        if (state == 2) continue; // expired
        string path;
        string name = NameOf(s, out path);
        if (rows.ContainsKey(name)) continue;
        ISimpleAudioVolume v = (ISimpleAudioVolume)s;
        float level;
        bool muted;
        v.GetMasterVolume(out level);
        v.GetMute(out muted);
        int pct = (int)Math.Round(level * 100);
        rows[name] = "{\"name\":" + Q(name) +
          ",\"volume\":" + pct.ToString(CultureInfo.InvariantCulture) +
          ",\"muted\":" + (muted ? "true" : "false") +
          ",\"active\":" + (state == 1 ? "true" : "false") +
          ",\"icon\":" + Q(IconOf(path)) + "}";
        order.Add(name);
      }
      StringBuilder sb = new StringBuilder("[");
      for (int i = 0; i < order.Count; i++) {
        if (i > 0) sb.Append(',');
        sb.Append(rows[order[i]]);
      }
      return sb.Append(']').ToString();
    }

    public static int SetVolume(string name, float level) {
      int count = 0;
      Guid ctx = Guid.Empty;
      foreach (IAudioSessionControl2 s in Sessions()) {
        string path;
        if (NameOf(s, out path) != name) continue;
        ((ISimpleAudioVolume)s).SetMasterVolume(Math.Max(0f, Math.Min(1f, level)), ref ctx);
        count++;
      }
      return count;
    }

    public static int SetMute(string name, bool mute) {
      int count = 0;
      Guid ctx = Guid.Empty;
      foreach (IAudioSessionControl2 s in Sessions()) {
        string path;
        if (NameOf(s, out path) != name) continue;
        ((ISimpleAudioVolume)s).SetMute(mute, ref ctx);
        count++;
      }
      return count;
    }
  }

  /* JSON string escaping shared by the classes below. */
  public static class Json {
    public static string Q(string s) {
      if (s == null) return "null";
      StringBuilder sb = new StringBuilder("\"");
      foreach (char ch in s) {
        if (ch == '"') sb.Append("\\\"");
        else if (ch == '\\') sb.Append("\\\\");
        else if (ch < ' ') sb.Append("\\u").Append(((int)ch).ToString("x4"));
        else sb.Append(ch);
      }
      return sb.Append('"').ToString();
    }
  }

  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory {
    [PreserveSig] int GetImage(NativeSize size, int flags, out IntPtr hbitmap);
  }

  [StructLayout(LayoutKind.Sequential)]
  struct NativeSize { public int cx; public int cy; }

  [StructLayout(LayoutKind.Sequential)]
  struct NativeBitmap {
    public int bmType; public int bmWidth; public int bmHeight; public int bmWidthBytes;
    public ushort bmPlanes; public ushort bmBitsPixel; public IntPtr bmBits;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct NativeBitmapInfoHeader {
    public uint biSize; public int biWidth; public int biHeight; public ushort biPlanes; public ushort biBitCount;
    public uint biCompression; public uint biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter;
    public uint biClrUsed; public uint biClrImportant;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct NativeDibSection {
    public NativeBitmap dsBm; public NativeBitmapInfoHeader dsBmih;
    public uint dsBitfields0; public uint dsBitfields1; public uint dsBitfields2;
    public IntPtr dshSection; public uint dsOffset;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct NativeRect { public int Left; public int Top; public int Right; public int Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  struct RecycleInfo { public int cbSize; public long i64Size; public long i64NumItems; }

  [StructLayout(LayoutKind.Sequential)]
  struct ThumbProps {
    public uint dwFlags; public NativeRect rcDestination; public NativeRect rcSource; public byte opacity;
    [MarshalAs(UnmanagedType.Bool)] public bool fVisible;
    [MarshalAs(UnmanagedType.Bool)] public bool fSourceClientAreaOnly;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct AppBarData {
    public int cbSize; public IntPtr hWnd; public uint uCallbackMessage; public uint uEdge;
    public NativeRect rc; public IntPtr lParam;
  }

  /* Windows, apps, icons, keyboard layouts, taskbar + work area. */
  public static class Win {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool altTab);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr h, IntPtr rgn, bool redraw);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int l, int t, int r, int b);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, ref NativeRect r, uint flags);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder s, ref int size);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int cls, out int info, int len, out int ret);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
    [DllImport("gdi32.dll", EntryPoint = "GetObjectW")] static extern int GetObjectDib(IntPtr h, int size, out NativeDibSection ds);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory item);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHQueryRecycleBin(string root, ref RecycleInfo info);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHEmptyRecycleBin(IntPtr h, string root, uint flags);
    [DllImport("shell32.dll")] static extern UIntPtr SHAppBarMessage(uint msg, ref AppBarData data);
    [DllImport("dwmapi.dll")] static extern int DwmRegisterThumbnail(IntPtr dest, IntPtr src, out IntPtr thumb);
    [DllImport("dwmapi.dll")] static extern int DwmUnregisterThumbnail(IntPtr thumb);
    [DllImport("dwmapi.dll")] static extern int DwmUpdateThumbnailProperties(IntPtr thumb, ref ThumbProps props);
    [DllImport("dwmapi.dll")] static extern int DwmQueryThumbnailSourceSize(IntPtr thumb, out NativeSize size);

    public static IntPtr LastForeground = IntPtr.Zero;
    static Dictionary<uint, string> pathCache = new Dictionary<uint, string>();
    static Dictionary<string, string> nameCache = new Dictionary<string, string>();
    static Dictionary<string, string> iconCache = new Dictionary<string, string>();
    static readonly object nameLock = new object();
    static readonly object iconLock = new object();

    // PathOf is used from two threads now (the PowerShell loop and the
    // Pulse heartbeat), so the cache is locked.
    static readonly object pathLock = new object();
    public static string PathOf(uint pid) {
      string cached;
      lock (pathLock) {
        if (pathCache.TryGetValue(pid, out cached)) return cached;
      }
      string result = null;
      IntPtr h = OpenProcess(0x1000, false, pid);
      if (h != IntPtr.Zero) {
        StringBuilder sb = new StringBuilder(1024);
        int size = sb.Capacity;
        if (QueryFullProcessImageName(h, 0, sb, ref size)) result = sb.ToString();
        CloseHandle(h);
      }
      lock (pathLock) {
        if (pathCache.Count > 500) pathCache.Clear();
        pathCache[pid] = result;
      }
      return result;
    }

    /* Running as administrator? Windows keeps programs that aren't from
       moving, restoring or photographing administrator windows (Task
       Manager, G-Helper…), so the dock needs to know which ones those are. */
    static int selfElevated = -1;
    public static bool SelfElevated() {
      if (selfElevated < 0) selfElevated = TokenElevated(GetCurrentProcess()) ? 1 : 0;
      return selfElevated == 1;
    }
    static bool TokenElevated(IntPtr process) {
      IntPtr tok;
      if (!OpenProcessToken(process, 0x8, out tok)) return false;
      try {
        int v, ret;
        return GetTokenInformation(tok, 20, out v, 4, out ret) && v != 0; // TokenElevation
      } finally { CloseHandle(tok); }
    }
    /* Can this account get administrator rights? Under UAC an
       administrator's programs start with a "limited" token, in which the
       Administrators group is switched off (deny-only), so looking for the
       group in it (what .NET's WindowsIdentity.Groups does) says no. The
       token's elevation type says it straight: 3 = limited (an
       administrator whose rights aren't switched on), 2 = full (they are).
       1 = no split token: UAC off, or a standard account; then the
       Administrators group decides (with UAC off it's enabled). */
    public static bool CanElevate() {
      if (SelfElevated()) return true;
      IntPtr tok;
      if (!OpenProcessToken(GetCurrentProcess(), 0x8, out tok)) return false;
      try {
        int v, ret;
        if (GetTokenInformation(tok, 18, out v, 4, out ret)) { // TokenElevationType
          if (v == 3 || v == 2) return true;
        }
      } finally { CloseHandle(tok); }
      try {
        return new System.Security.Principal.WindowsPrincipal(System.Security.Principal.WindowsIdentity.GetCurrent())
          .IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
      } catch (Exception) { return false; }
    }
    static readonly Dictionary<uint, bool> adminCache = new Dictionary<uint, bool>();
    // a process we can't look inside (its token is closed to us) is one
    // with more rights than us
    public static bool IsAdminProcess(uint pid) {
      lock (pathLock) {
        bool c;
        if (adminCache.TryGetValue(pid, out c)) return c;
      }
      bool admin = false;
      IntPtr h = OpenProcess(0x1000, false, pid);
      if (h != IntPtr.Zero) {
        IntPtr tok;
        if (OpenProcessToken(h, 0x8, out tok)) {
          int v, ret;
          admin = GetTokenInformation(tok, 20, out v, 4, out ret) && v != 0;
          CloseHandle(tok);
        } else admin = Marshal.GetLastWin32Error() == 5;
        CloseHandle(h);
      }
      lock (pathLock) {
        if (adminCache.Count > 500) adminCache.Clear();
        adminCache[pid] = admin;
      }
      return admin;
    }

    public static bool IsZebar(string path) {
      return path != null && Path.GetFileName(path).Equals("zebar.exe", StringComparison.OrdinalIgnoreCase);
    }

    /* Remember the last real app window you used (not the bar/dock). */
    public static void TrackForeground() {
      IntPtr h = GetForegroundWindow();
      if (h == IntPtr.Zero) return;
      h = GetAncestor(h, 3);
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (IsZebar(PathOf(pid))) return;
      StringBuilder cls = new StringBuilder(64);
      GetClassName(h, cls, 64);
      string c = cls.ToString();
      if (c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd" || c == "Progman" || c == "WorkerW") return;
      LastForeground = h;
    }

    public static string Title(IntPtr h) {
      int n = GetWindowTextLength(h);
      StringBuilder sb = new StringBuilder(n + 1);
      GetWindowText(h, sb, sb.Capacity);
      return sb.ToString();
    }

    public static bool IsTaskbarWindow(IntPtr h) {
      if (!IsWindowVisible(h)) return false;
      if (GetWindow(h, 4) != IntPtr.Zero) return false; // owned popups
      long ex = GetWindowLongPtr(h, -20).ToInt64();
      bool appWindow = (ex & 0x40000) != 0;
      if ((ex & 0x80) != 0 && !appWindow) return false; // tool windows
      if ((ex & 0x08000000) != 0 && !appWindow) return false; // no-activate
      if (GetWindowTextLength(h) == 0) return false;
      int cloaked;
      if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
      StringBuilder cls = new StringBuilder(64);
      GetClassName(h, cls, 64);
      string c = cls.ToString();
      if (c == "Progman" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd" || c == "Windows.UI.Core.CoreWindow") return false;
      return true;
    }

    /* Store apps run inside ApplicationFrameHost; find the real app. */
    static string UwpPath(IntPtr h, uint hostPid) {
      string found = null;
      EnumChildWindows(h, (c, l) => {
        uint pid;
        GetWindowThreadProcessId(c, out pid);
        if (pid != hostPid) {
          found = PathOf(pid);
          return false;
        }
        return true;
      }, IntPtr.Zero);
      return found;
    }

    public static string NameOf(string path) {
      string n;
      lock (nameLock) {
        if (nameCache.TryGetValue(path, out n)) return n;
      }
      n = null;
      try {
        string d = FileVersionInfo.GetVersionInfo(path).FileDescription;
        if (!string.IsNullOrEmpty(d)) n = d.Trim();
      } catch (Exception) { }
      if (string.IsNullOrEmpty(n)) n = Path.GetFileNameWithoutExtension(path);
      if (n == "Windows Explorer") n = "File Explorer";
      lock (nameLock) {
        if (nameCache.Count > 500) nameCache.Clear();
        nameCache[path] = n;
      }
      return n;
    }

    /* Open windows grouped by app, in z-order (most recent first). */
    public static string WindowsJson() {
      TrackForeground();
      List<string> order = new List<string>();
      Dictionary<string, List<string>> wins = new Dictionary<string, List<string>>();
      Dictionary<string, string> paths = new Dictionary<string, string>();
      Dictionary<string, List<string>> ids = new Dictionary<string, List<string>>();
      string activeKey = null;
      EnumWindows((h, l) => {
        if (!IsTaskbarWindow(h)) return true;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        string path = PathOf(pid);
        if (path == null || IsZebar(path)) return true;
        if (Path.GetFileName(path).Equals("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase)) {
          string real = UwpPath(h, pid);
          if (real != null) path = real;
        }
        string key = path.ToLowerInvariant();
        if (!wins.ContainsKey(key)) {
          wins[key] = new List<string>();
          paths[key] = path;
          ids[key] = new List<string>();
          order.Add(key);
        }
        string aid = AppIds.ForWindow(h, pid);
        if (!string.IsNullOrEmpty(aid) && !ids[key].Contains(aid)) ids[key].Add(aid);
        wins[key].Add("{\"hwnd\":" + h.ToInt64().ToString(CultureInfo.InvariantCulture) +
          ",\"title\":" + Json.Q(Title(h)) +
          ",\"min\":" + (IsIconic(h) ? "true" : "false") +
          ",\"admin\":" + (IsAdminProcess(pid) ? "true" : "false") + "}");
        if (h == LastForeground) activeKey = key;
        return true;
      }, IntPtr.Zero);
      StringBuilder sb = new StringBuilder("{\"active\":" + Json.Q(activeKey) + ",\"apps\":[");
      for (int i = 0; i < order.Count; i++) {
        string k = order[i];
        if (i > 0) sb.Append(',');
        List<string> qi = new List<string>();
        foreach (string a in ids[k]) qi.Add(Json.Q(a));
        sb.Append("{\"key\":" + Json.Q(k) + ",\"path\":" + Json.Q(paths[k]) + ",\"name\":" + Json.Q(NameOf(paths[k])) +
          ",\"ids\":[" + string.Join(",", qi.ToArray()) + "]" +
          ",\"windows\":[" + string.Join(",", wins[k].ToArray()) + "]}");
      }
      return sb.Append("]}").ToString();
    }

    /* Bring a window forward (restoring it if minimized). */
    public static void Activate(long hwnd) {
      IntPtr h = new IntPtr(hwnd);
      if (!IsWindow(h)) return;
      if (IsIconic(h)) ShowWindow(h, 9);
      // A harmless synthetic key press lets us take the foreground.
      keybd_event(0, 0, 0, UIntPtr.Zero);
      keybd_event(0, 0, 2, UIntPtr.Zero);
      if (!SetForegroundWindow(h)) SwitchToThisWindow(h, true);
      LastForeground = h;
    }
    // the same, saying how it went: {ok, gone, admin} ("admin": it's an
    // administrator window that Windows wouldn't let us bring forward)
    public static string ActivateJson(long hwnd) {
      IntPtr h = new IntPtr(hwnd);
      if (!IsWindow(h)) return "{\"ok\":false,\"gone\":true}";
      Activate(hwnd);
      Thread.Sleep(60);
      bool front = GetAncestor(GetForegroundWindow(), 3) == h && !IsIconic(h);
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      bool blocked = !front && !SelfElevated() && IsAdminProcess(pid);
      return "{\"ok\":" + (front ? "true" : "false") + ",\"admin\":" + (blocked ? "true" : "false") + "}";
    }

    public static void Minimize(long hwnd) { ShowWindow(new IntPtr(hwnd), 6); }

    public static void Close(long hwnd) { PostMessage(new IntPtr(hwnd), 0x10, IntPtr.Zero, IntPtr.Zero); }

    /* What's wrong with this path before trying to open it: null = fine,
       "missing" = the file is gone, "target:<path>" = a shortcut whose
       program is gone. Store apps, shell: places and web links are fine. */
    public static string Problem(string path) {
      if (string.IsNullOrEmpty(path)) return "missing";
      if (Regex.IsMatch(path, @"^(shell:|[a-zA-Z][a-zA-Z0-9+.-]*://|ms-[a-z-]+:)")) return null;
      try {
        if (!File.Exists(path) && !Directory.Exists(path)) return "missing";
        if (path.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase)) {
          string t = Shortcuts.Target(path);
          if (!string.IsNullOrEmpty(t) && !File.Exists(t) && !Directory.Exists(t)) return "target:" + t;
        }
      } catch (Exception) { }
      return null;
    }

    // null = started; otherwise what went wrong
    public static string Launch(string path) {
      string bad = Problem(path);
      if (bad != null) return bad;
      string err = null;
      Front.After(() => {
        try {
          Unelevated.Start(path, null, null);
        } catch (Exception e) {
          err = e.Message;
        }
      });
      return err;
    }

    /* Show a file selected in File Explorer. false = it isn't there. */
    public static bool OpenFileLocation(string path) {
      if (string.IsNullOrEmpty(path)) return false;
      if (File.Exists(path)) Front.OpenFolder(Path.GetDirectoryName(path), path);
      else if (Directory.Exists(path)) Front.OpenFolder(path, null);
      else return false;
      return true;
    }

    /* End every process running from this exe (like Task Manager's
       "End task"). File Explorer is restarted instead of left dead. */
    public static int EndTask(string path) {
      if (string.IsNullOrEmpty(path)) return 0;
      int killed = 0;
      int self = Process.GetCurrentProcess().Id;
      foreach (Process p in Process.GetProcesses()) {
        try {
          if (p.Id == self) continue;
          string pp = PathOf((uint)p.Id);
          if (pp == null || !pp.Equals(path, StringComparison.OrdinalIgnoreCase)) continue;
          p.Kill();
          killed++;
        } catch (Exception) { }
      }
      lock (pathLock) { pathCache.Clear(); }
      if (killed > 0 && Path.GetFileName(path).Equals("explorer.exe", StringComparison.OrdinalIgnoreCase)) {
        // Windows normally brings its shell back by itself; only if it
        // doesn't, start it (as administrator we'd rather not: wait longer)
        int waited = 0, limit = SelfElevated() ? 4000 : 800;
        while (waited < limit && Process.GetProcessesByName("explorer").Length == 0) { Thread.Sleep(200); waited += 200; }
        if (Process.GetProcessesByName("explorer").Length == 0) Process.Start("explorer.exe");
      }
      return killed;
    }

    /* Bring forward the app with this id (a media session's app id, e.g.
       "Spotify.exe", "Chrome", or a Store app's id). */
    public static bool FocusApp(string id) {
      if (string.IsNullOrEmpty(id)) return false;
      string want = id.ToLowerInvariant();
      string bare = want.EndsWith(".exe") ? want.Substring(0, want.Length - 4) : want;
      IntPtr found = IntPtr.Zero;
      EnumWindows((h, l) => {
        if (!IsTaskbarWindow(h)) return true;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        string path = PathOf(pid);
        if (path == null) return true;
        if (Path.GetFileName(path).Equals("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase)) {
          string real = UwpPath(h, pid);
          if (real != null) path = real;
        }
        string exe = Path.GetFileNameWithoutExtension(path).ToLowerInvariant();
        string dir = path.ToLowerInvariant();
        if (exe == bare || bare.Contains(exe) || (bare.Contains("!") && dir.Contains(bare.Split('_')[0]))) {
          found = h;
          return false;
        }
        return true;
      }, IntPtr.Zero);
      if (found != IntPtr.Zero) {
        Activate(found.ToInt64());
        return true;
      }
      // No window (e.g. playing from the tray): start the app again; apps
      // like Spotify then bring their running window back.
      foreach (Process p in Process.GetProcesses()) {
        try {
          string pp = PathOf((uint)p.Id);
          if (pp == null) continue;
          if (Path.GetFileNameWithoutExtension(pp).ToLowerInvariant() != bare) continue;
          Launch(pp);
          return true;
        } catch (Exception) { }
      }
      if (id.Contains("!")) {
        OpenShell("shell:AppsFolder\\" + id);
        return true;
      }
      return false;
    }

    /* The icon of the app behind a media session ("Spotify.exe", "Chrome",
       a Store app's id…), for when a song has no cover. */
    public static string AppIconFor(string id, int size) {
      if (string.IsNullOrEmpty(id)) return null;
      if (id.Contains("!")) return Icon("shell:AppsFolder\\" + id, size);
      string bare = id.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? id.Substring(0, id.Length - 4) : id;
      try {
        foreach (Process p in Process.GetProcessesByName(bare)) {
          string path = PathOf((uint)p.Id);
          p.Dispose();
          if (path != null) return Icon(path, size);
        }
      } catch (Exception) { }
      // apps that registered an app id with their Start menu shortcut
      return Icon("shell:AppsFolder\\" + id, size);
    }

    /* Exe name of a tray icon's owner window (for a stable tray order). */
    public static string OwnerExe(long hwnd) {
      uint pid;
      GetWindowThreadProcessId(new IntPtr(hwnd), out pid);
      string p = PathOf(pid);
      return p == null ? "" : Path.GetFileName(p).ToLowerInvariant();
    }

    /* The app you were last using: window, exe path, name. */
    public static string ForegroundJson() {
      IntPtr h = LastForeground;
      if (h == IntPtr.Zero || !IsWindow(h)) return "{}";
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      string path = PathOf(pid);
      if (path != null && Path.GetFileName(path).Equals("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase)) {
        string real = UwpPath(h, pid);
        if (real != null) path = real;
      }
      return "{\"hwnd\":" + h.ToInt64().ToString(CultureInfo.InvariantCulture) +
        ",\"path\":" + Json.Q(path) +
        ",\"name\":" + Json.Q(path != null ? NameOf(path) : null) +
        ",\"title\":" + Json.Q(Title(h)) + "}";
    }

    /* Tap the Windows key to open Start. */
    public static void StartMenu() {
      keybd_event(0x5B, 0, 0, UIntPtr.Zero);
      keybd_event(0x5B, 0, 2, UIntPtr.Zero);
    }

    /* Opens a shell place (Downloads, the Recycle Bin, a Store app…). The
       window is made by File Explorer's own process, which Windows doesn't
       let come to the front by itself, so it's brought forward for it. */
    public static void OpenShell(string what) {
      Front.After(() => Unelevated.Start("explorer.exe", what, null));
    }

    /* Small STA worker pool so Shell icon extraction runs concurrently
       without blocking PowerShell or running COM shell APIs on MTA threads. */
    class IconJob {
      public string Path;
      public int Size;
      public string Result;
      public ManualResetEvent Done;
    }
    static readonly object iconPoolLock = new object();
    static readonly Queue<IconJob> iconQueue = new Queue<IconJob>();
    static bool iconPoolStarted = false;
    static void EnsureIconPool() {
      lock (iconPoolLock) {
        if (iconPoolStarted) return;
        iconPoolStarted = true;
        for (int i = 0; i < 3; i++) {
          Thread t = new Thread(() => {
            while (true) {
              IconJob job;
              lock (iconPoolLock) {
                while (iconQueue.Count == 0) Monitor.Wait(iconPoolLock);
                job = iconQueue.Dequeue();
              }
              try { job.Result = Icon(job.Path, job.Size); } catch (Exception) { job.Result = null; }
              try { job.Done.Set(); } catch (Exception) { }
            }
          });
          t.SetApartmentState(ApartmentState.STA);
          t.IsBackground = true;
          t.Start();
        }
      }
    }

    public static string IconSta(string path, int size) {
      if (string.IsNullOrEmpty(path)) return null;
      string key = path.ToLowerInvariant() + "|" + size;
      string cached;
      lock (iconLock) {
        if (iconCache.TryGetValue(key, out cached)) return cached;
      }
      EnsureIconPool();
      using (ManualResetEvent done = new ManualResetEvent(false)) {
        IconJob job = new IconJob { Path = path, Size = size, Done = done };
        lock (iconPoolLock) {
          iconQueue.Enqueue(job);
          Monitor.Pulse(iconPoolLock);
        }
        done.WaitOne(8000);
        return job.Result;
      }
    }

    /* Large icon for a file / shortcut as a PNG data URL. */
    public static string Icon(string path, int size) {
      if (string.IsNullOrEmpty(path)) return null;
      string key = path.ToLowerInvariant() + "|" + size;
      string cached;
      lock (iconLock) {
        if (iconCache.TryGetValue(key, out cached)) return cached;
      }
      string result = null;
      try {
        IShellItemImageFactory f;
        SHCreateItemFromParsingName(path, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out f);
        NativeSize sz = new NativeSize();
        sz.cx = size;
        sz.cy = size;
        IntPtr hbm;
        if (f.GetImage(sz, 0x1 | 0x4, out hbm) == 0 && hbm != IntPtr.Zero) {
          try { result = BitmapToPng(hbm); } finally { DeleteObject(hbm); }
        }
        Marshal.ReleaseComObject(f);
      } catch (Exception) { }
      if (result == null) {
        try {
          using (System.Drawing.Icon ico = System.Drawing.Icon.ExtractAssociatedIcon(path))
          using (System.Drawing.Bitmap bmp = ico.ToBitmap())
          using (MemoryStream ms = new MemoryStream()) {
            bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
            result = "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
          }
        } catch (Exception) { }
      }
      lock (iconLock) {
        if (iconCache.Count > 400) iconCache.Clear();
        iconCache[key] = result;
      }
      return result;
    }

    /* Copies a 32-bit DIB (with alpha) into a PNG. */
    static string BitmapToPng(IntPtr hbm) {
      NativeDibSection ds;
      int got = GetObjectDib(hbm, Marshal.SizeOf(typeof(NativeDibSection)), out ds);
      if (got == 0 || ds.dsBm.bmBits == IntPtr.Zero || ds.dsBm.bmBitsPixel != 32) {
        using (System.Drawing.Bitmap b = System.Drawing.Image.FromHbitmap(hbm))
        using (MemoryStream ms = new MemoryStream()) {
          b.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
          return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
        }
      }
      int w = ds.dsBm.bmWidth;
      int h = ds.dsBm.bmHeight;
      int stride = ds.dsBm.bmWidthBytes;
      using (System.Drawing.Bitmap src = new System.Drawing.Bitmap(w, h, stride, System.Drawing.Imaging.PixelFormat.Format32bppPArgb, ds.dsBm.bmBits))
      using (System.Drawing.Bitmap copy = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppArgb)) {
        using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(copy)) {
          g.DrawImage(src, 0, 0, w, h);
        }
        // Bottom-up DIBs come out upside down.
        if (got > Marshal.SizeOf(typeof(NativeBitmap)) && ds.dsBmih.biHeight > 0) {
          copy.RotateFlip(System.Drawing.RotateFlipType.RotateNoneFlipY);
        }
        using (MemoryStream ms = new MemoryStream()) {
          copy.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
          return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
        }
      }
    }

    /* Clip a window to a rounded rectangle (clicks outside pass through).
       w < 0 removes the clip; w == 0 clips everything away (hidden). */
    public static bool SetRegion(string title, int x, int y, int w, int h, int radius) {
      return SetRegion(title, x, y, w, h, radius, 0, 0, 0, 0);
    }
    [DllImport("gdi32.dll")] static extern int CombineRgn(IntPtr dest, IntPtr a, IntPtr b, int mode);
    /* Puts the window titled `title` right under the one titled `above` (both
       stay always on top). */
    [DllImport("user32.dll", EntryPoint = "SetWindowPos")] static extern bool PlaceAt(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    public static bool PlaceBelow(string title, string above) {
      IntPtr me = FindWindow(null, title), other = FindWindow(null, above);
      if (me == IntPtr.Zero || other == IntPtr.Zero) return false;
      return PlaceAt(me, other, 0, 0, 0, 0, 0x1 | 0x2 | 0x10); // no size, no move, no activate
    }

    /* cw/ch > 0: all of the window except that rectangle (w < 0 only) */
    public static bool SetRegion(string title, int x, int y, int w, int h, int radius, int cx, int cy, int cw, int ch) {
      IntPtr win = FindWindow(null, title);
      if (win == IntPtr.Zero) return false;
      if (w < 0 && cw > 0 && ch > 0) {
        IntPtr all = CreateRectRgn(0, 0, 100000, 100000);
        IntPtr cut = CreateRectRgn(cx, cy, cx + cw, cy + ch);
        CombineRgn(all, all, cut, 4); // RGN_DIFF
        DeleteObject(cut);
        SetWindowRgn(win, all, true); // the window owns the region afterwards
        return true;
      }
      if (w < 0) {
        SetWindowRgn(win, IntPtr.Zero, true);
        return true;
      }
      IntPtr rgn = w == 0
        ? CreateRectRgn(0, 0, 0, 0)
        : CreateRoundRectRgn(x, y, x + w + 1, y + h + 1, radius * 2, radius * 2);
      SetWindowRgn(win, rgn, true); // the window owns the region afterwards
      return true;
    }

    /* ---------- keyboard layouts ---------- */
    public static long CurrentLayout() {
      IntPtr h = LastForeground != IntPtr.Zero ? LastForeground : GetForegroundWindow();
      uint pid;
      uint thread = GetWindowThreadProcessId(h, out pid);
      return GetKeyboardLayout(thread).ToInt64();
    }

    public static string LayoutCode(long hkl) {
      try {
        return new CultureInfo((int)(hkl & 0xFFFF)).TwoLetterISOLanguageName.ToUpperInvariant();
      } catch (Exception) {
        return "??";
      }
    }

    public static string LayoutsJson() {
      long current = CurrentLayout();
      StringBuilder sb = new StringBuilder("{\"current\":" + current.ToString(CultureInfo.InvariantCulture) + ",\"layouts\":[");
      bool first = true;
      foreach (System.Windows.Forms.InputLanguage l in System.Windows.Forms.InputLanguage.InstalledInputLanguages) {
        if (!first) sb.Append(',');
        first = false;
        long hkl = l.Handle.ToInt64();
        sb.Append("{\"hkl\":" + hkl.ToString(CultureInfo.InvariantCulture) +
          ",\"code\":" + Json.Q(LayoutCode(hkl)) +
          ",\"name\":" + Json.Q(l.Culture.DisplayName) +
          ",\"layout\":" + Json.Q(l.LayoutName) + "}");
      }
      return sb.Append("]}").ToString();
    }

    /* Switch keyboard layout. Clicking the bar's menu makes the bar the
       active window, so ask it to switch (Windows applies that to every
       app by default), ask the app you were using too, then hand focus
       back to that app. */
    public static void SetLayout(long hkl) {
      IntPtr layout = new IntPtr(hkl);
      IntPtr fg = GetForegroundWindow();
      if (fg != IntPtr.Zero) PostMessage(fg, 0x50, IntPtr.Zero, layout);
      IntPtr app = LastForeground;
      if (app != IntPtr.Zero && app != fg) {
        PostMessage(app, 0x50, IntPtr.Zero, layout);
        Thread.Sleep(60);
        Activate(app.ToInt64());
        PostMessage(app, 0x50, IntPtr.Zero, layout);
      }
    }

    /* ---------- recycle bin ---------- */
    public static long BinCount() {
      RecycleInfo info = new RecycleInfo();
      info.cbSize = Marshal.SizeOf(typeof(RecycleInfo));
      if (SHQueryRecycleBin(null, ref info) != 0) return -1;
      return info.i64NumItems;
    }

    public static void EmptyBin() { SHEmptyRecycleBin(IntPtr.Zero, null, 0); }

    // the keyboard's media keys: whatever is playing (the same as Windows'
    // own media keys) skips, goes back, or pauses/plays
    public static bool MediaKey(string which) {
      byte vk;
      if (which == "next") vk = 0xB0;
      else if (which == "prev") vk = 0xB1;
      else if (which == "playpause") vk = 0xB3;
      else return false;
      keybd_event(vk, 0, 0x0001, UIntPtr.Zero);          // down (extended key)
      keybd_event(vk, 0, 0x0001 | 0x0002, UIntPtr.Zero); // up
      return true;
    }

    /* ---------- Windows taskbar + work area ---------- */
    // Explorer's taskbar windows only. Pane Killer's own tray reader (Tray,
    // in the bar's helper) is a hidden window of the same class
    // ("Shell_TrayWnd"), so tray icons reach it: showing *that* one (when
    // "Hide the Windows taskbar" was turned off) put a big blank white
    // window on top of everything.
    public static List<IntPtr> TaskbarWindows() {
      List<IntPtr> list = new List<IntPtr>();
      EnumWindows((h, l) => {
        StringBuilder cls = new StringBuilder(64);
        GetClassName(h, cls, 64);
        string c = cls.ToString();
        if ((c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") && IsExplorers(h)) list.Add(h);
        return true;
      }, IntPtr.Zero);
      return list;
    }
    static bool IsExplorers(IntPtr h) {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid == 0) return false;
      string path = PathOf(pid);
      // (a process we can't look into isn't one of ours: keep it)
      return path == null || Path.GetFileName(path).Equals("explorer.exe", StringComparison.OrdinalIgnoreCase);
    }
    static IntPtr ExplorerTaskbar() {
      foreach (IntPtr h in TaskbarWindows()) {
        StringBuilder cls = new StringBuilder(64);
        GetClassName(h, cls, 64);
        if (cls.ToString() == "Shell_TrayWnd") return h;
      }
      return IntPtr.Zero;
    }

    /* Turn the taskbar's own auto-hide on while the dock runs: Windows then
       gives apps the whole screen by itself. The old setting is restored
       when the dock closes. */
    static int savedTaskbarState = -1;
    static readonly object taskbarLock = new object();
    public static void SetAutoHideAsync(bool on) {
      ThreadPool.QueueUserWorkItem(_ => {
        try { SetAutoHide(on); } catch (Exception) { }
      });
    }
    public static void SetAutoHide(bool on) {
      lock (taskbarLock) {
        AppBarData d = new AppBarData();
        d.cbSize = Marshal.SizeOf(typeof(AppBarData));
        d.hWnd = ExplorerTaskbar();
        if (d.hWnd == IntPtr.Zero) return;
        int state = (int)SHAppBarMessage(4, ref d).ToUInt32(); // ABM_GETSTATE
        if (on) {
          if (savedTaskbarState < 0) savedTaskbarState = state;
          if ((state & 1) != 0) return;
          d.lParam = new IntPtr(state | 1);
        } else {
          if (savedTaskbarState < 0) return;
          d.lParam = new IntPtr(savedTaskbarState);
          savedTaskbarState = -1;
        }
        SHAppBarMessage(10, ref d); // ABM_SETSTATE
      }
    }

    public static int HideTaskbar() {
      int hidden = 0;
      foreach (IntPtr h in TaskbarWindows()) {
        if (IsWindowVisible(h)) { ShowWindow(h, 0); hidden++; }
      }
      return hidden;
    }

    public static void ShowTaskbar() {
      foreach (IntPtr h in TaskbarWindows()) ShowWindow(h, 8);
    }

    static bool savedArea = false;
    static NativeRect originalArea;

    /* Keep the bottom `reserve` px of the main screen free so maximized
       windows stop above the dock. */
    public static void EnsureWorkArea(int reserve) {
      NativeRect cur = new NativeRect();
      SystemParametersInfo(0x30, 0, ref cur, 0);
      if (!savedArea) {
        originalArea = cur;
        savedArea = true;
      }
      int sw = GetSystemMetrics(0);
      int sh = GetSystemMetrics(1);
      if (cur.Left == 0 && cur.Top == 0 && cur.Right == sw && cur.Bottom == sh - reserve) return;
      NativeRect want = new NativeRect();
      want.Left = 0;
      want.Top = 0;
      want.Right = sw;
      want.Bottom = sh - reserve;
      SystemParametersInfo(0x2F, 0, ref want, 0x2);
    }

    public static void RestoreWorkArea() {
      if (!savedArea) return;
      SystemParametersInfo(0x2F, 0, ref originalArea, 0x2);
      savedArea = false;
    }
  }

  /* ---------- live window previews ----------
     Windows only lets a program draw live previews into its *own* windows,
     so we make small click-through windows that sit exactly on top of the
     dock's preview frames and draw the previews into those. */
  class ThumbForm : System.Windows.Forms.Form {
    public IntPtr Thumb = IntPtr.Zero;
    public ThumbForm() {
      FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
      ShowInTaskbar = false;
      StartPosition = System.Windows.Forms.FormStartPosition.Manual;
      BackColor = System.Drawing.Color.FromArgb(1, 1, 1);
      TransparencyKey = BackColor;
      TopMost = true;
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override System.Windows.Forms.CreateParams CreateParams {
      get {
        System.Windows.Forms.CreateParams cp = base.CreateParams;
        // tool window, never activates, clicks pass through
        cp.ExStyle |= 0x80 | 0x08000000 | 0x20 | 0x80000;
        return cp;
      }
    }
  }

  public static class Thumbs {
    [DllImport("dwmapi.dll")] static extern int DwmRegisterThumbnail(IntPtr dest, IntPtr src, out IntPtr thumb);
    [DllImport("dwmapi.dll")] static extern int DwmUnregisterThumbnail(IntPtr thumb);
    [DllImport("dwmapi.dll")] static extern int DwmUpdateThumbnailProperties(IntPtr thumb, ref ThumbProps props);
    [DllImport("dwmapi.dll")] static extern int DwmQueryThumbnailSourceSize(IntPtr thumb, out NativeSize size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out NativeRect r);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);

    static Dictionary<long, ThumbForm> forms = new Dictionary<long, ThumbForm>();
    static Dictionary<long, int> fade = new Dictionary<long, int>();
    static System.Windows.Forms.Timer fadeTimer;

    /* spec: "hwnd,x,y,w,h;..." in the dock window's pixels; empty clears. */
    public static int Set(string title, string spec) {
      int shown = 0;
      UiThread.Invoke(() => { shown = SetOnUi(title, spec); });
      return shown;
    }

    static int SetOnUi(string title, string spec) {
      Dictionary<long, int[]> want = new Dictionary<long, int[]>();
      if (!string.IsNullOrEmpty(spec)) {
        foreach (string part in spec.Split(';')) {
          string[] f = part.Split(',');
          if (f.Length != 5) continue;
          want[long.Parse(f[0], CultureInfo.InvariantCulture)] = new int[] {
            int.Parse(f[1], CultureInfo.InvariantCulture), int.Parse(f[2], CultureInfo.InvariantCulture),
            int.Parse(f[3], CultureInfo.InvariantCulture), int.Parse(f[4], CultureInfo.InvariantCulture)
          };
        }
      }
      IntPtr dock = FindWindow(null, title);
      NativeRect wr = new NativeRect();
      if (dock == IntPtr.Zero || !GetWindowRect(dock, out wr)) want.Clear();

      foreach (long h in new List<long>(forms.Keys)) {
        if (want.ContainsKey(h)) continue;
        ThumbForm old = forms[h];
        if (old.Thumb != IntPtr.Zero) DwmUnregisterThumbnail(old.Thumb);
        old.Close();
        old.Dispose();
        forms.Remove(h);
      }

      int shown = 0;
      foreach (KeyValuePair<long, int[]> kv in want) {
        ThumbForm f;
        if (!forms.TryGetValue(kv.Key, out f)) {
          f = new ThumbForm();
          IntPtr fh = f.Handle;
          IntPtr t;
          if (DwmRegisterThumbnail(fh, new IntPtr(kv.Key), out t) != 0) {
            f.Dispose();
            continue;
          }
          f.Thumb = t;
          forms[kv.Key] = f;
        }
        NativeSize src;
        if (DwmQueryThumbnailSourceSize(f.Thumb, out src) != 0 || src.cx <= 0 || src.cy <= 0) continue;
        int[] r = kv.Value;
        double scale = Math.Min((double)r[2] / src.cx, (double)r[3] / src.cy);
        int w = Math.Max(1, (int)(src.cx * scale));
        int hgt = Math.Max(1, (int)(src.cy * scale));
        int x = wr.Left + r[0] + (r[2] - w) / 2;
        int y = wr.Top + r[1] + (r[3] - hgt) / 2;
        f.Bounds = new System.Drawing.Rectangle(x, y, w, hgt);
        if (!f.Visible) f.Show();
        // keep it above the dock window
        SetWindowPos(f.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
        int op;
        if (!fade.TryGetValue(kv.Key, out op)) {
          op = 0; // new: fade in
          fade[kv.Key] = 0;
        }
        Apply(f, w, hgt, op);
        shown++;
      }
      foreach (long h in new List<long>(fade.Keys)) if (!forms.ContainsKey(h)) fade.Remove(h);
      if (fadeTimer == null) {
        fadeTimer = new System.Windows.Forms.Timer();
        fadeTimer.Interval = 16;
        fadeTimer.Tick += (s, e) => Step();
      }
      fadeTimer.Start();
      return shown;
    }

    static void Apply(ThumbForm f, int w, int h, int opacity) {
      ThumbProps p = new ThumbProps();
      p.dwFlags = 0x1 | 0x4 | 0x8 | 0x10;
      p.rcDestination.Left = 0;
      p.rcDestination.Top = 0;
      p.rcDestination.Right = w;
      p.rcDestination.Bottom = h;
      p.opacity = (byte)Math.Max(0, Math.Min(255, opacity));
      p.fVisible = true;
      p.fSourceClientAreaOnly = false;
      DwmUpdateThumbnailProperties(f.Thumb, ref p);
    }

    static void Step() {
      bool busy = false;
      foreach (long h in new List<long>(fade.Keys)) {
        ThumbForm f;
        if (!forms.TryGetValue(h, out f)) continue;
        int op = fade[h];
        if (op >= 255) continue;
        op = Math.Min(255, op + 32);
        fade[h] = op;
        Apply(f, f.Width, f.Height, op);
        busy = true;
      }
      if (!busy) fadeTimer.Stop();
    }
  }

  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemNamed {
    [PreserveSig] int BindToHandler(IntPtr pbc, IntPtr bhid, IntPtr riid, out IntPtr ppv);
    [PreserveSig] int GetParent(out IntPtr parent);
    [PreserveSig] int GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
  }

  [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]
  class ApplicationActivationManagerCom { }

  [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IApplicationActivationManager {
    [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
  }

  /* ---------- Windows notifications ----------
     Windows keeps every notification in a small SQLite database in your
     user folder; we read it with Windows' own SQLite (winsqlite3.dll). */
  public static class Notifs {
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_open_v2")] static extern int Open(byte[] path, out IntPtr db, int flags, IntPtr vfs);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_close")] static extern int CloseDb(IntPtr db);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_busy_timeout")] static extern int BusyTimeout(IntPtr db, int ms);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_prepare_v2")] static extern int Prepare(IntPtr db, byte[] sql, int n, out IntPtr stmt, IntPtr tail);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_step")] static extern int Step(IntPtr stmt);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_finalize")] static extern int FinalizeStmt(IntPtr stmt);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_int64")] static extern long ColInt64(IntPtr stmt, int i);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_blob")] static extern IntPtr ColBlob(IntPtr stmt, int i);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_bytes")] static extern int ColBytes(IntPtr stmt, int i);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemNamed item);

    static Dictionary<string, string> names = new Dictionary<string, string>();
    public static string LastError = "";

    static byte[] Z(string s) { return Encoding.UTF8.GetBytes(s + "\0"); }

    static string Text(IntPtr stmt, int i) {
      IntPtr p = ColBlob(stmt, i);
      int n = ColBytes(stmt, i);
      if (p == IntPtr.Zero || n <= 0) return "";
      byte[] b = new byte[n];
      Marshal.Copy(p, b, 0, n);
      return Encoding.UTF8.GetString(b);
    }

    /* A value an app registered for its app id (HKCU, then HKLM:
       Software\Classes\AppUserModelId\<id>), e.g. DisplayName, IconUri. */
    static string Registered(string aumid, string value) {
      foreach (Microsoft.Win32.RegistryKey hive in new Microsoft.Win32.RegistryKey[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine }) {
        try {
          using (Microsoft.Win32.RegistryKey k = hive.OpenSubKey("Software\\Classes\\AppUserModelId\\" + aumid)) {
            if (k == null) continue;
            object v = k.GetValue(value);
            if (v != null && v.ToString().Length > 0) return Environment.ExpandEnvironmentVariables(v.ToString());
          }
        } catch (Exception) { }
      }
      return null;
    }

    /* The picture for a notification's app, the way Windows finds it: the
       picture the app registered for its app id, its Start menu entry, the
       running program of that name; Windows' own notifications get the
       Settings icon. */
    static readonly Dictionary<string, string> appIcons = new Dictionary<string, string>();
    public static string AppIcon(string aumid, int size) {
      if (string.IsNullOrEmpty(aumid)) return null;
      string key = aumid.ToLowerInvariant() + "|" + size;
      lock (appIcons) {
        string had;
        if (appIcons.TryGetValue(key, out had)) return had;
      }
      string r = null;
      try {
        string uri = Registered(aumid, "IconUri");
        if (!string.IsNullOrEmpty(uri)) {
          if (uri.StartsWith("file:", StringComparison.OrdinalIgnoreCase)) uri = new Uri(uri).LocalPath;
          string file = uri;
          int comma = file.LastIndexOf(',');
          if (comma > 2 && !File.Exists(file)) file = file.Substring(0, comma);
          if (File.Exists(file)) {
            string ext = Path.GetExtension(file).ToLowerInvariant();
            if (ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".bmp" || ext == ".gif") r = ImageData(file, size);
            else if (ext == ".ico") {
              using (System.Drawing.Icon ico = new System.Drawing.Icon(file, size, size))
              using (System.Drawing.Bitmap bmp = ico.ToBitmap())
              using (MemoryStream ms = new MemoryStream()) {
                bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                r = "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
              }
            } else r = Win.Icon(file, size);
          }
        }
      } catch (Exception) { }
      if (r == null) r = Win.Icon("shell:AppsFolder\\" + aumid, size);
      if (r == null) {
        // an app id that's just a program's name (e.g. "Chrome", "Spotify.exe")
        string bare = aumid.Split('!')[0];
        int dot = bare.LastIndexOf('.');
        string last = dot >= 0 && dot < bare.Length - 1 ? bare.Substring(dot + 1) : bare;
        if (last.Equals("exe", StringComparison.OrdinalIgnoreCase)) last = Path.GetFileNameWithoutExtension(bare);
        try {
          foreach (Process pr in Process.GetProcessesByName(last)) {
            string path = Win.PathOf((uint)pr.Id);
            pr.Dispose();
            if (path != null) { r = Win.Icon(path, size); if (r != null) break; }
          }
        } catch (Exception) { }
      }
      if (r == null && aumid.StartsWith("Windows.", StringComparison.OrdinalIgnoreCase))
        r = Win.Icon("shell:AppsFolder\\windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel", size);
      lock (appIcons) appIcons[key] = r;
      return r;
    }

    /* Friendly app name for a notification's app id. */
    public static string AppName(string aumid) {
      if (string.IsNullOrEmpty(aumid)) return "Windows";
      string n;
      if (names.TryGetValue(aumid, out n)) return n;
      n = null;
      try {
        IShellItemNamed item;
        SHCreateItemFromParsingName("shell:AppsFolder\\" + aumid, IntPtr.Zero, typeof(IShellItemNamed).GUID, out item);
        string dn;
        if (item.GetDisplayName(0, out dn) == 0 && !string.IsNullOrEmpty(dn)) n = dn;
        Marshal.ReleaseComObject(item);
      } catch (Exception) { }
      // apps that send notifications without a Start menu entry register a
      // name (and a picture) for their app id instead
      if (n == null) {
        string reg = Registered(aumid, "DisplayName");
        if (!string.IsNullOrEmpty(reg) && !reg.StartsWith("@") && !reg.StartsWith("ms-resource:", StringComparison.OrdinalIgnoreCase)) n = reg;
      }
      if (n == null && aumid.StartsWith("Windows.SystemToast.", StringComparison.OrdinalIgnoreCase)) n = "Windows";
      if (n == null) {
        n = aumid;
        int bang = n.IndexOf('!');
        if (bang > 0) n = n.Substring(0, bang);
        int dot = n.LastIndexOf('.');
        if (dot >= 0 && dot < n.Length - 1) n = n.Substring(dot + 1);
        int us = n.IndexOf('_');
        if (us > 0) n = n.Substring(0, us);
      }
      names[aumid] = n;
      return n;
    }

    static string Query(string dbPath, int limit) {
      IntPtr db;
      if (Open(Z(dbPath), out db, 1, IntPtr.Zero) != 0) {
        LastError = "open failed";
        if (db != IntPtr.Zero) CloseDb(db);
        return null;
      }
      BusyTimeout(db, 400);
      string sql = "SELECT n.Id, n.ArrivalTime, n.Payload, h.PrimaryId FROM Notification n " +
        "LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId " +
        "WHERE n.Type = 'toast' ORDER BY n.Id DESC LIMIT " + limit;
      IntPtr stmt;
      if (Prepare(db, Z(sql), -1, out stmt, IntPtr.Zero) != 0) {
        LastError = "prepare failed";
        CloseDb(db);
        return null;
      }
      StringBuilder sb = new StringBuilder("[");
      bool first = true;
      int rc;
      while ((rc = Step(stmt)) == 100) {
        long id = ColInt64(stmt, 0);
        long arrival = ColInt64(stmt, 1);
        string payload = Text(stmt, 2);
        string aumid = Text(stmt, 3);
        string title = "";
        string body = "";
        string launch = "";
        bool protocol = false;
        string image = "";
        string logo = "";
        try {
          XmlDocument doc = new XmlDocument();
          doc.LoadXml(payload);
          XmlNodeList texts = doc.SelectNodes("//binding/text");
          List<string> parts = new List<string>();
          foreach (XmlNode t in texts) {
            string v = t.InnerText.Trim();
            if (v.Length > 0) parts.Add(v);
          }
          if (parts.Count > 0) title = parts[0];
          if (parts.Count > 1) body = string.Join("\n", parts.GetRange(1, parts.Count - 1).ToArray());
          XmlElement root = doc.DocumentElement;
          if (root != null) {
            launch = root.GetAttribute("launch");
            protocol = root.GetAttribute("activationType") == "protocol";
          }
          // the picture attached to the notification (not the app logo)
          foreach (XmlNode img in doc.SelectNodes("//binding/image")) {
            XmlElement e = img as XmlElement;
            if (e == null) continue;
            string place = e.GetAttribute("placement");
            string src = e.GetAttribute("src");
            if (string.IsNullOrEmpty(src)) continue;
            // (the sender's picture, e.g. who messaged you, shown in place
            // of the app's)
            if (place == "appLogoOverride") { if (logo.Length == 0) logo = ResolveImage(src, aumid); continue; }
            if (image.Length == 0) image = ResolveImage(src, aumid);
          }
        } catch (Exception) { }
        if (title.Length == 0 && body.Length == 0) continue;
        long ms = 0;
        try { ms = (long)(DateTime.FromFileTimeUtc(arrival) - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; } catch (Exception) { }
        if (!first) sb.Append(',');
        first = false;
        sb.Append("{\"id\":" + id.ToString(CultureInfo.InvariantCulture) +
          ",\"time\":" + ms.ToString(CultureInfo.InvariantCulture) +
          ",\"aumid\":" + Json.Q(aumid) +
          ",\"app\":" + Json.Q(AppName(aumid)) +
          ",\"title\":" + Json.Q(title) +
          ",\"body\":" + Json.Q(body) +
          ",\"launch\":" + Json.Q(launch) +
          ",\"protocol\":" + (protocol ? "true" : "false") +
          ",\"image\":" + Json.Q(image) +
          ",\"logo\":" + Json.Q(logo) + "}");
      }
      FinalizeStmt(stmt);
      CloseDb(db);
      if (rc != 101) {
        LastError = "step returned " + rc;
        return null;
      }
      return sb.Append(']').ToString();
    }

    /* file:/// and ms-appdata:/// image addresses -> a path on disk. */
    static string ResolveImage(string src, string aumid) {
      try {
        if (src.StartsWith("file:", StringComparison.OrdinalIgnoreCase)) return new Uri(src).LocalPath;
        if (src.StartsWith("ms-appdata:///", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty(aumid)) {
          string family = aumid.Split('!')[0];
          string rest = Uri.UnescapeDataString(src.Substring("ms-appdata:///".Length)).Replace('/', '\\');
          string folder = null;
          if (rest.StartsWith("local\\", StringComparison.OrdinalIgnoreCase)) { folder = "LocalState"; rest = rest.Substring(6); }
          else if (rest.StartsWith("temp\\", StringComparison.OrdinalIgnoreCase)) { folder = "TempState"; rest = rest.Substring(5); }
          else if (rest.StartsWith("roaming\\", StringComparison.OrdinalIgnoreCase)) { folder = "RoamingState"; rest = rest.Substring(8); }
          if (folder != null) {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(Path.Combine(Path.Combine(Path.Combine(local, "Packages"), family), folder), rest);
          }
        }
        if (File.Exists(src)) return src;
      } catch (Exception) { }
      return "";
    }

    /* Picture bytes (e.g. a song's cover), shrunk to fit max×max, as a
       data URL. JPEG for photos (covers are big), PNG if it has see-through
       parts. */
    [DllImport("shcore.dll")]
    static extern int CreateStreamOverRandomAccessStream([MarshalAs(UnmanagedType.IUnknown)] object randomAccessStream, ref Guid riid, out IntPtr stream);

    /* The bytes of a Windows Runtime stream (e.g. a song's cover from
       Windows' media sessions). Windows PowerShell can't read those itself,
       so the stream is turned into a classic COM stream and read here.
       Returns null (and the reason in LastStreamError) if it can't. */
    public static string LastStreamError = "";
    public static byte[] WinRtStreamBytes(object randomAccessStream) {
      LastStreamError = "";
      if (randomAccessStream == null) { LastStreamError = "no stream"; return null; }
      Guid iidStream = new Guid("0000000C-0000-0000-C000-000000000046");
      IntPtr p = IntPtr.Zero;
      IntPtr got = Marshal.AllocHGlobal(4);
      try {
        int hr = CreateStreamOverRandomAccessStream(randomAccessStream, ref iidStream, out p);
        if (hr != 0 || p == IntPtr.Zero) { LastStreamError = "couldn't open it (0x" + hr.ToString("X8") + ")"; return null; }
        System.Runtime.InteropServices.ComTypes.IStream st = (System.Runtime.InteropServices.ComTypes.IStream)Marshal.GetObjectForIUnknown(p);
        try {
          st.Seek(0, 0, IntPtr.Zero);
          using (MemoryStream ms = new MemoryStream()) {
            byte[] buf = new byte[65536];
            while (ms.Length < 20000000) {
              Marshal.WriteInt32(got, 0);
              st.Read(buf, buf.Length, got);
              int n = Marshal.ReadInt32(got);
              if (n <= 0) break;
              ms.Write(buf, 0, n);
            }
            if (ms.Length == 0) { LastStreamError = "it was empty"; return null; }
            return ms.ToArray();
          }
        } finally {
          try { Marshal.ReleaseComObject(st); } catch (Exception) { }
        }
      } catch (Exception e) {
        LastStreamError = e.Message;
        return null;
      } finally {
        if (p != IntPtr.Zero) Marshal.Release(p);
        Marshal.FreeHGlobal(got);
      }
    }

    public static string ImageBytes(byte[] bytes, int max) {
      if (bytes == null || bytes.Length == 0) return null;
      try {
        using (MemoryStream src = new MemoryStream(bytes))
        using (System.Drawing.Image img = System.Drawing.Image.FromStream(src)) {
          double scale = Math.Min(1.0, Math.Min((double)max / img.Width, (double)max / img.Height));
          int w = Math.Max(1, (int)Math.Round(img.Width * scale));
          int h = Math.Max(1, (int)Math.Round(img.Height * scale));
          bool alpha = (img.Flags & 0x2) != 0; // ImageFlagsHasAlpha
          using (System.Drawing.Bitmap bmp = new System.Drawing.Bitmap(w, h, alpha ? System.Drawing.Imaging.PixelFormat.Format32bppArgb : System.Drawing.Imaging.PixelFormat.Format24bppRgb))
          using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(bmp))
          using (MemoryStream ms = new MemoryStream()) {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
            g.DrawImage(img, 0, 0, w, h);
            if (alpha) {
              bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
              return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
            }
            System.Drawing.Imaging.ImageCodecInfo jpeg = null;
            foreach (System.Drawing.Imaging.ImageCodecInfo ci in System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders())
              if (ci.MimeType == "image/jpeg") jpeg = ci;
            if (jpeg == null) {
              bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
              return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
            }
            System.Drawing.Imaging.EncoderParameters ep = new System.Drawing.Imaging.EncoderParameters(1);
            ep.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 88L);
            bmp.Save(ms, jpeg, ep);
            return "data:image/jpeg;base64," + Convert.ToBase64String(ms.ToArray());
          }
        }
      } catch (Exception) {
        return null;
      }
    }

    /* A picture on disk, shrunk, as a PNG data URL. */
    public static string ImageData(string path, int max) {
      if (string.IsNullOrEmpty(path) || !File.Exists(path)) return null;
      try {
        using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        using (System.Drawing.Image img = System.Drawing.Image.FromStream(fs)) {
          double scale = Math.Min(1.0, Math.Min((double)max / img.Width, (double)max / img.Height));
          int w = Math.Max(1, (int)(img.Width * scale));
          int h = Math.Max(1, (int)(img.Height * scale));
          using (System.Drawing.Bitmap bmp = new System.Drawing.Bitmap(w, h))
          using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(bmp))
          using (MemoryStream ms = new MemoryStream()) {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.DrawImage(img, 0, 0, w, h);
            bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
            return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
          }
        }
      } catch (Exception) {
        return null;
      }
    }

    /* Do what clicking Windows' own notification would do: run its link,
       or start the app with the notification's launch arguments (Store
       apps like Snipping Tool), or just open the app. */
    // (and then the app's window is brought to the front: see Front.ToApp)
    public static string Activate(string aumid, string launch, bool protocol) {
      string result = "failed";
      Front.ToApp(aumid, () => { result = ActivateCore(aumid, launch, protocol); });
      return result;
    }
    static string ActivateCore(string aumid, string launch, bool protocol) {
      try {
        if (!string.IsNullOrEmpty(launch) && (protocol || Regex.IsMatch(launch, "^[a-zA-Z][a-zA-Z0-9+.-]*:[^\\\\]"))) {
          Unelevated.Start(launch, null, null);
          return "protocol";
        }
        if (!string.IsNullOrEmpty(aumid) && aumid.Contains("!")) {
          IApplicationActivationManager m = (IApplicationActivationManager)new ApplicationActivationManagerCom();
          uint pid;
          int hr = m.ActivateApplication(aumid, launch ?? "", 0, out pid);
          if (hr == 0) return "activated";
        }
        if (!string.IsNullOrEmpty(aumid)) {
          Unelevated.Start("explorer.exe", "shell:AppsFolder\\" + aumid, null);
          return "opened";
        }
      } catch (Exception e) {
        LastError = e.Message;
      }
      return "failed";
    }

    /* A cheap fingerprint of the notification database (how many toasts,
       the newest one's number). The notify helper asks every 1.5 s and says
       NOTIF when it changes: Windows doesn't always let the file watcher
       know (the database is kept open, and its -wal file is rewritten in
       place, so its size and date often don't change). */
    public static string Signature() {
      string live = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft\\Windows\\Notifications\\wpndatabase.db");
      if (!File.Exists(live)) return "";
      IntPtr db;
      if (Open(Z(live), out db, 1, IntPtr.Zero) != 0) {
        if (db != IntPtr.Zero) CloseDb(db);
        return null;
      }
      try {
        BusyTimeout(db, 200);
        IntPtr stmt;
        if (Prepare(db, Z("SELECT COUNT(*), COALESCE(MAX(Id), 0) FROM Notification WHERE Type = 'toast'"), -1, out stmt, IntPtr.Zero) != 0) return null;
        try {
          if (Step(stmt) != 100) return null;
          return ColInt64(stmt, 0).ToString(CultureInfo.InvariantCulture) + ":" + ColInt64(stmt, 1).ToString(CultureInfo.InvariantCulture);
        } finally { FinalizeStmt(stmt); }
      } finally { CloseDb(db); }
    }

    /* Latest notifications as JSON. Reads the live database; if Windows has
       it locked, reads a fresh copy instead. */
    public static string List(int limit) {
      string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft\\Windows\\Notifications");
      string live = Path.Combine(dir, "wpndatabase.db");
      if (!File.Exists(live)) {
        LastError = "no database";
        return "[]";
      }
      string result = null;
      try { result = Query(live, limit); } catch (Exception e) { LastError = e.Message; }
      if (result != null) return result;
      try {
        string tmp = Path.Combine(Path.GetTempPath(), "retrobar-wpn");
        Directory.CreateDirectory(tmp);
        string copy = Path.Combine(tmp, "wpn.db");
        File.Copy(live, copy, true);
        if (File.Exists(live + "-wal")) File.Copy(live + "-wal", copy + "-wal", true);
        else if (File.Exists(copy + "-wal")) File.Delete(copy + "-wal");
        result = Query(copy, limit);
      } catch (Exception e) { LastError = e.Message; }
      return result ?? "[]";
    }
  }

  /* One background thread with a Windows message loop, shared by the
     preview windows, the keyboard hook and dialogs. */
  public static class UiThread {
    static System.Windows.Forms.Form host;
    static readonly object gate = new object();

    public static void Invoke(Action a) {
      lock (gate) {
        if (host == null) {
          ManualResetEvent ready = new ManualResetEvent(false);
          Thread ui = new Thread(() => {
            host = new System.Windows.Forms.Form();
            IntPtr h = host.Handle;
            ready.Set();
            System.Windows.Forms.Application.Run();
          });
          ui.SetApartmentState(ApartmentState.STA);
          ui.IsBackground = true;
          ui.Start();
          ready.WaitOne(3000);
        }
      }
      if (host != null) host.Invoke(a);
    }
  }

  /* ---------- starting things with normal rights ----------
     When Pane Killer runs as administrator, whatever it starts would run as
     administrator too (and an administrator Chrome, Spotify or Explorer
     window misbehaves). So everything it opens is handed to File Explorer,
     which starts it with your normal rights, exactly as if you had
     double-clicked it. Without administrator rights things just start the
     normal way. (Raymond Chen's "launch unelevated from an elevated
     process" technique, via the desktop's shell view.) */
  [ComImport, Guid("85CB6900-4D95-11CF-960C-0080C7F4EE85"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
  interface IShellWindowsDual {
    void Slot0(); void Slot1(); void Slot2(); void Slot3(); void Slot4(); void Slot5(); void Slot6(); void Slot7();
    [return: MarshalAs(UnmanagedType.IDispatch)]
    object FindWindowSW([In, MarshalAs(UnmanagedType.Struct)] ref object loc, [In, MarshalAs(UnmanagedType.Struct)] ref object root, int swClass, out int hwnd, int options);
  }
  [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IComServiceProvider {
    [PreserveSig] int QueryService(ref Guid service, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object obj);
  }
  [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellBrowserSlots {
    // IOleWindow (2) + IShellBrowser up to QueryActiveShellView (10)
    void S0(); void S1(); void S2(); void S3(); void S4(); void S5(); void S6(); void S7(); void S8(); void S9(); void S10(); void S11();
    [PreserveSig] int QueryActiveShellView([MarshalAs(UnmanagedType.Interface)] out IShellViewSlots view);
  }
  [ComImport, Guid("000214E3-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellViewSlots {
    // IOleWindow (2) + IShellView up to GetItemObject (10)
    void S0(); void S1(); void S2(); void S3(); void S4(); void S5(); void S6(); void S7(); void S8(); void S9(); void S10(); void S11();
    [PreserveSig] int GetItemObject(uint item, ref Guid riid, [MarshalAs(UnmanagedType.IDispatch)] out object obj);
  }

  public static class Unelevated {
    static object shell; // Explorer's Shell.Application, reached through the desktop
    public static string LastError = "";

    static object Desktop() {
      if (shell != null) return shell;
      object windows = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39")));
      object loc = 0; // the desktop
      object root = null;
      int hwnd;
      object disp = ((IShellWindowsDual)windows).FindWindowSW(ref loc, ref root, 8 /* SWC_DESKTOP */, out hwnd, 1 /* SWFO_NEEDDISPATCH */);
      Guid topBrowser = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
      Guid iidBrowser = new Guid("000214E2-0000-0000-C000-000000000046");
      object browser;
      int hr = ((IComServiceProvider)disp).QueryService(ref topBrowser, ref iidBrowser, out browser);
      if (hr != 0) throw new COMException("no desktop browser", hr);
      IShellViewSlots view;
      hr = ((IShellBrowserSlots)browser).QueryActiveShellView(out view);
      if (hr != 0) throw new COMException("no desktop view", hr);
      Guid iidDispatch = new Guid("00020400-0000-0000-C000-000000000046");
      object bg;
      hr = view.GetItemObject(0 /* SVGIO_BACKGROUND */, ref iidDispatch, out bg);
      if (hr != 0) throw new COMException("no desktop view object", hr);
      shell = bg.GetType().InvokeMember("Application", System.Reflection.BindingFlags.GetProperty, null, bg, null);
      return shell;
    }

    /* Opens a file, program, folder, shell: place or link. */
    public static void Start(string file, string args, string dir) {
      Run(file, args, dir, null);
    }

    public static void Run(string file, string args, string dir, string verb) {
      if (!Win.SelfElevated() || verb == "runas") {
        ProcessStartInfo psi = new ProcessStartInfo(file);
        if (!string.IsNullOrEmpty(args)) psi.Arguments = args;
        if (!string.IsNullOrEmpty(dir)) psi.WorkingDirectory = dir;
        if (!string.IsNullOrEmpty(verb)) psi.Verb = verb;
        psi.UseShellExecute = true;
        Process.Start(psi);
        return;
      }
      Exception failed = null;
      UiThread.Invoke(() => {
        try {
          object sh = Desktop();
          sh.GetType().InvokeMember("ShellExecute", System.Reflection.BindingFlags.InvokeMethod, null, sh,
            new object[] { file, args ?? "", dir ?? "", verb ?? "", 1 });
        } catch (Exception e) {
          shell = null; // Explorer may have restarted: look it up again next time
          failed = e;
        }
      });
      if (failed == null) return;
      LastError = failed.Message;
      // Explorer couldn't be asked: start it ourselves rather than not at all
      ProcessStartInfo p2 = new ProcessStartInfo(file);
      if (!string.IsNullOrEmpty(args)) p2.Arguments = args;
      if (!string.IsNullOrEmpty(dir)) p2.WorkingDirectory = dir;
      p2.UseShellExecute = true;
      Process.Start(p2);
    }
  }

  /* ---------- what a shortcut points at ----------
     Pins can be Start-menu shortcuts (e.g. pinned from the search). The dock
     matches open windows to pins by program, so it needs the program the
     shortcut really starts, and its arguments (web apps all start Chrome's
     launcher, so for those only the app ID can tell them apart). */
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
  class ShellLinkCom { }

  [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int cch, IntPtr findData, uint flags);
    void GetIDList(out IntPtr pidl);
    void SetIDList(IntPtr pidl);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int cch);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int cch);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int cch);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(out short key);
    void SetHotkey(short key);
    void GetShowCmd(out int cmd);
    void SetShowCmd(int cmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int cch, out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string rel, uint reserved);
    void Resolve(IntPtr hwnd, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
  }

  public static class Shortcuts {
    class Info { public string Target; public string Args; public long Stamp; }
    static readonly Dictionary<string, Info> cache = new Dictionary<string, Info>(StringComparer.OrdinalIgnoreCase);
    static readonly object lk = new object();

    static Info Read(string path) {
      Info r = new Info { Target = "", Args = "" };
      if (string.IsNullOrEmpty(path) || !path.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase)) return r;
      long stamp = 0;
      try { stamp = File.GetLastWriteTimeUtc(path).Ticks; } catch (Exception) { }
      lock (lk) {
        Info c;
        if (cache.TryGetValue(path, out c) && c.Stamp == stamp) return c;
      }
      object o = null;
      try {
        o = new ShellLinkCom();
        ((System.Runtime.InteropServices.ComTypes.IPersistFile)o).Load(path, 0);
        IShellLinkW l = (IShellLinkW)o;
        StringBuilder sb = new StringBuilder(1024);
        // 0x4 = raw path (environment variables not expanded yet)
        l.GetPath(sb, sb.Capacity, IntPtr.Zero, 0x4);
        r.Target = Environment.ExpandEnvironmentVariables(sb.ToString());
        StringBuilder a = new StringBuilder(2048);
        l.GetArguments(a, a.Capacity);
        r.Args = a.ToString();
      } catch (Exception) {
      } finally {
        if (o != null) try { Marshal.ReleaseComObject(o); } catch (Exception) { }
      }
      r.Stamp = stamp;
      lock (lk) {
        if (cache.Count > 500) cache.Clear();
        cache[path] = r;
      }
      return r;
    }
    public static string Target(string path) { return Read(path).Target; }
    public static string Args(string path) { return Read(path).Args; }
  }

  /* ---------- confetti ----------
     Right-clicking the dock's search button fires pixel confetti from both
     bottom corners of the screen. It's drawn in a see-through window that
     clicks pass straight through; only the spots where pieces were or are
     get repainted, and the window closes itself when the last piece has
     fallen off the screen. */
  class ConfettiForm : System.Windows.Forms.Form {
    public Action<Graphics, Rectangle> Painter;
    public ConfettiForm() {
      FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
      ShowInTaskbar = false;
      StartPosition = System.Windows.Forms.FormStartPosition.Manual;
      BackColor = Color.FromArgb(1, 0, 1);
      TransparencyKey = BackColor;
      TopMost = true;
      SetStyle(System.Windows.Forms.ControlStyles.AllPaintingInWmPaint | System.Windows.Forms.ControlStyles.UserPaint | System.Windows.Forms.ControlStyles.Opaque, true);
      DoubleBuffered = false;
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override System.Windows.Forms.CreateParams CreateParams {
      get {
        System.Windows.Forms.CreateParams cp = base.CreateParams;
        // tool window, never activates, clicks pass through, always on top
        cp.ExStyle |= 0x80 | 0x08000000 | 0x20 | 0x80000 | 0x8;
        return cp;
      }
    }
    protected override void OnPaint(System.Windows.Forms.PaintEventArgs e) {
      if (Painter != null) Painter(e.Graphics, e.ClipRectangle);
    }
  }

  /* ---------- see-through bars ----------
     With "See-through bars" on, the top bar and the dock show a blur of
     what's behind them instead of black. Windows only blurs whole windows
     (not part of a web page), so the blur is a separate plain window that
     sits right under the bar's window, shaped like the bar's background,
     and slides in and out with it. */
  class BlurForm : System.Windows.Forms.Form {
    [StructLayout(LayoutKind.Sequential)] struct AccentPolicy { public int State; public int Flags; public uint Color; public int AnimationId; }
    [StructLayout(LayoutKind.Sequential)] struct CompositionData { public int Attribute; public IntPtr Data; public int Size; }
    [DllImport("user32.dll")] static extern int SetWindowCompositionAttribute(IntPtr h, ref CompositionData d);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int value, int size);

    public BlurForm() {
      FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
      ShowInTaskbar = false;
      StartPosition = System.Windows.Forms.FormStartPosition.Manual;
      // black is drawn as "nothing", so only the blur shows
      BackColor = Color.Black;
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override System.Windows.Forms.CreateParams CreateParams {
      get {
        System.Windows.Forms.CreateParams cp = base.CreateParams;
        // tool window (not in Alt+Tab), never activates, always on top
        cp.ExStyle |= 0x80 | 0x08000000 | 0x8;
        return cp;
      }
    }
    // (it sits under the bar, which takes the clicks; this is for the
    // moment it slides past)
    protected override void WndProc(ref System.Windows.Forms.Message m) {
      if (m.Msg == 0x84) { // WM_NCHITTEST
        m.Result = new IntPtr(-1); // HTTRANSPARENT
        return;
      }
      base.WndProc(ref m);
    }
    // Windows 11 rounds windows itself (8 px, scaled with the screen); the
    // blur ignores a window's own shape, so that's the only way to round it.
    public static readonly bool CanRound = Environment.OSVersion.Version.Build >= 22000;
    int rounded = -1;
    public void SetRound(bool round) {
      int want = round ? 1 : 0;
      if (want == rounded || !CanRound) return;
      rounded = want;
      try {
        int pref = round ? 2 : 1; // DWMWCP_ROUND / DWMWCP_DONOTROUND
        DwmSetWindowAttribute(Handle, 33, ref pref, 4);
        int noBorder = unchecked((int)0xFFFFFFFE); // DWMWA_COLOR_NONE
        DwmSetWindowAttribute(Handle, 34, ref noBorder, 4);
      } catch (Exception) { }
    }
    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      rounded = -1;
      SetRound(false);
      AccentPolicy a = new AccentPolicy();
      a.State = 3; // blur behind
      int size = Marshal.SizeOf(a);
      IntPtr p = Marshal.AllocHGlobal(size);
      try {
        Marshal.StructureToPtr(a, p, false);
        CompositionData d = new CompositionData();
        d.Attribute = 19; // WCA_ACCENT_POLICY
        d.Data = p;
        d.Size = size;
        SetWindowCompositionAttribute(Handle, ref d);
      } finally {
        Marshal.FreeHGlobal(p);
      }
    }
  }

  public static class Backdrop {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out BRect r);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr h, IntPtr rgn, bool redraw);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [StructLayout(LayoutKind.Sequential)] struct BRect { public int L, T, R, B; }

    // a value gliding from one number to another along a CSS-style curve
    class Glide {
      public double From, To;
      long start;
      int ms;
      double x1, y1, x2, y2;
      public Glide(double v) { From = To = v; }
      public void Go(double to, int duration, double[] ease, long now) {
        From = At(now);
        To = to;
        start = now;
        ms = Math.Max(0, duration);
        if (ease != null && ease.Length == 4) { x1 = ease[0]; y1 = ease[1]; x2 = ease[2]; y2 = ease[3]; }
        else { x1 = 0.25; y1 = 0.1; x2 = 0.25; y2 = 1; }
      }
      public bool Done(long now) { return ms <= 0 || now - start >= ms; }
      public double At(long now) {
        if (Done(now)) return To;
        double t = (now - start) / (double)ms;
        return From + (To - From) * Curve(t);
      }
      // cubic-bezier(x1, y1, x2, y2) at time t (0..1)
      double Curve(double t) {
        double s = t;
        for (int i = 0; i < 8; i++) {
          double x = Bez(s, x1, x2) - t;
          if (Math.Abs(x) < 1e-4) break;
          double dx = BezD(s, x1, x2);
          if (Math.Abs(dx) < 1e-6) break;
          s -= x / dx;
        }
        if (s < 0 || s > 1 || Math.Abs(Bez(s, x1, x2) - t) > 1e-3) {
          double lo = 0, hi = 1;
          s = t;
          for (int i = 0; i < 30; i++) {
            if (Bez(s, x1, x2) < t) lo = s; else hi = s;
            s = (lo + hi) / 2;
          }
        }
        return Bez(s, y1, y2);
      }
      static double Bez(double s, double p1, double p2) {
        double u = 1 - s;
        return 3 * u * u * s * p1 + 3 * u * s * s * p2 + s * s * s;
      }
      static double BezD(double s, double p1, double p2) {
        double u = 1 - s;
        return 3 * u * u * p1 + 6 * u * s * (p2 - p1) + 3 * s * s * (1 - p2);
      }
    }

    // One blurred window per piece of glass (the bar's band, an open menu,
    // a notification…), each right under its widget's window.
    class Slot {
      public BlurForm Form;
      public readonly Glide X = new Glide(0), Y = new Glide(0), W = new Glide(0), H = new Glide(0);
      public int Radius;
      public bool On;          // wanted; false: going away (hidden once its glide ends)
      public bool Gone = true; // away and hidden
      public bool Visible;
      public string OwnerTitle = ""; // the widget window it sits under
      public IntPtr Owner = IntPtr.Zero;
      public long Seq = -1;    // the newest order it got (they can arrive out of order)
      public bool Clip;        // only show it inside this part of the widget's window
      public int CL, CT, CR, CB;
      public string LastShape = "";
      public long LastZ;
      public bool WasMoving;
      // where it last was when shown (for Replay)
      public bool HasLast;
      public int LX, LY, LW, LH;
      public bool Moving(long now) { return !X.Done(now) || !Y.Done(now) || !W.Done(now) || !H.Done(now); }
      public void Jump(double x, double y, double w, double h, long now) {
        X.Go(x, 0, null, now); Y.Go(y, 0, null, now); W.Go(w, 0, null, now); H.Go(h, 0, null, now);
      }
    }
    static readonly Dictionary<string, Slot> slots = new Dictionary<string, Slot>();
    static readonly Stopwatch clock = Stopwatch.StartNew();
    [DllImport("dwmapi.dll")] static extern int DwmFlush();
    [DllImport("user32.dll")] static extern bool RedrawWindow(IntPtr h, IntPtr rect, IntPtr rgn, uint flags);

    /* The glass has a thread of its own, so it never waits behind anything
       else, and while something moves it's updated once per screen refresh
       (in step with Windows drawing the screen), not on a timer. */
    static System.Windows.Forms.Form host;
    static System.Windows.Forms.Timer idle; // keeps an eye on the windows when nothing moves
    static bool looping;
    static readonly object gate = new object();
    static void Post(Action a) {
      lock (gate) {
        if (host == null) {
          ManualResetEvent ready = new ManualResetEvent(false);
          Thread t = new Thread(() => {
            host = new System.Windows.Forms.Form();
            IntPtr hh = host.Handle;
            idle = new System.Windows.Forms.Timer();
            idle.Interval = 500;
            idle.Tick += (o, ev) => Step();
            ready.Set();
            System.Windows.Forms.Application.Run();
          });
          t.SetApartmentState(ApartmentState.STA);
          t.IsBackground = true;
          t.Start();
          ready.WaitOne(3000);
        }
      }
      if (host != null) host.BeginInvoke(a);
    }
    static void Loop() {
      if (looping) return;
      looping = true;
      host.BeginInvoke((Action)Frame);
    }
    // something moved a widget window (the settings window being dragged):
    // keep the glass with it, frame by frame, for a moment
    static long followUntil;
    public static void Refresh() {
      if (host == null) return;
      Post(() => {
        followUntil = clock.ElapsedMilliseconds + 250;
        idle.Start();
        Step();
        Loop();
      });
    }
    static void Frame() {
      bool moving = Step() || clock.ElapsedMilliseconds < followUntil;
      if (!moving) {
        looping = false;
        return;
      }
      try { DwmFlush(); } catch (Exception) { Thread.Sleep(8); } // wait for the next screen refresh
      host.BeginInvoke((Action)Frame);
    }

    /* What the widgets send ({"cmd":"backdrop", "g": …}), answered by the
       helper's server straight away (see Server.Handle): pieces separated
       by ';', each
         id|show|x|y|w|h|r|from(0/1)|fx|fy|fw|fh|ms|e1|e2|e3|e4|seq|clip(0/1)|cx|cy|cw|ch
       in the widget window's pixels (id is URI-escaped). */
    public static void FromWire(string title, string g) {
      if (string.IsNullOrEmpty(g)) return;
      foreach (string one in g.Split(';')) {
        string[] f = one.Split('|');
        if (f.Length < 23) continue;
        try {
          Func<int, int> I = i => int.Parse(f[i], CultureInfo.InvariantCulture);
          Func<int, double> D = i => double.Parse(f[i], CultureInfo.InvariantCulture);
          Set(title, Uri.UnescapeDataString(f[0]), f[1] == "1", false, I(2), I(3), I(4), I(5), I(6),
            f[7] == "1", I(8), I(9), I(10), I(11), I(12), new double[] { D(13), D(14), D(15), D(16) },
            long.Parse(f[17], CultureInfo.InvariantCulture), f[18] == "1", I(19), I(20), I(21), I(22));
        } catch (Exception) { }
      }
    }
    public static void Off(string title) {
      Set(title, "", false, true, 0, 0, 0, 0, 0, false, 0, 0, 0, 0, 0, null, -1, false, 0, 0, 0, 0);
    }

    /* One piece of glass under the window titled `title`, by name (`id`).
       x, y, w, h and the corner radius r are in that window's pixels.
       show: glide there (starting from the `from` rectangle if it wasn't
       showing: hasFrom); show = false: glide there, then go away.
       ms/ease: how (a CSS cubic-bezier). clip: only the part inside that
       rectangle shows (it slides out from behind something). off = true:
       all of that window's glass away at once (see-through turned off). */
    public static void Set(string title, string id, bool show, bool off, int x, int y, int w, int h, int r,
                           bool hasFrom, int fx, int fy, int fw, int fh, int ms, double[] ease,
                           long seq, bool clip, int cx, int cy, int cw, int ch) {
      Post(() => {
        long now = clock.ElapsedMilliseconds;
        string ot = title ?? "";
        if (off) {
          foreach (Slot a in slots.Values) {
            if (a.OwnerTitle != ot) continue;
            a.On = false;
            a.Gone = true;
            a.Seq = -1;
            a.HasLast = false;
            HideSlot(a);
          }
          return;
        }
        string key = ot + "|" + (id ?? "");
        Slot s;
        if (!slots.TryGetValue(key, out s)) {
          s = new Slot();
          s.OwnerTitle = ot;
          slots[key] = s;
        }
        if (seq >= 0) {
          if (seq < s.Seq) return; // an older order that arrived late
          s.Seq = seq;
        }
        if (!show) {
          if (s.Gone) return; // already away
          s.On = false;
        } else {
          if (s.Gone) {
            if (hasFrom) s.Jump(fx, fy, fw, fh, now);
            else {
              s.Jump(x, y, w, h, now);
              ms = 0;
            }
          }
          s.On = true;
          s.Gone = false;
          s.HasLast = true;
          s.LX = x; s.LY = y; s.LW = w; s.LH = h;
        }
        s.Radius = Math.Max(0, r);
        s.Clip = clip;
        s.CL = cx; s.CT = cy; s.CR = cx + cw; s.CB = cy + ch;
        s.X.Go(x, ms, ease, now);
        s.Y.Go(y, ms, ease, now);
        s.W.Go(w, ms, ease, now);
        s.H.Go(h, ms, ease, now);
        idle.Start();
        Step();
        Loop();
      });
    }

    /* A window that was hidden is shown again (the settings window): its
       glass comes back right away, unrolling the way it does when the page
       asks for it. A page in a window that was hidden can take a moment to
       wake up and ask, and the window showed without its glass meanwhile.
       When the page's own request arrives it carries on from here. */
    public static void Replay(string title) {
      Post(() => {
        long now = clock.ElapsedMilliseconds;
        bool any = false;
        foreach (Slot s in slots.Values) {
          if (s.OwnerTitle != (title ?? "") || !s.Gone || !s.HasLast) continue;
          s.Jump(s.LX, s.LY, s.LW, 0, now);
          double[] ease = { 0.22, 1, 0.36, 1 };
          s.X.Go(s.LX, 320, ease, now);
          s.Y.Go(s.LY, 320, ease, now);
          s.W.Go(s.LW, 320, ease, now);
          s.H.Go(s.LH, 320, ease, now);
          s.On = true;
          s.Gone = false;
          any = true;
        }
        if (!any) return;
        idle.Start();
        Step();
        Loop();
      });
    }

    static void HideSlot(Slot s) {
      if (s.Form != null && s.Visible) ShowWindow(s.Form.Handle, 0); // SW_HIDE
      s.Visible = false;
      s.LastShape = "";
    }

    // puts every piece where it is now; true while any of them moves
    static bool Step() {
      long now = clock.ElapsedMilliseconds;
      bool moving = false, any = false;
      foreach (Slot s in slots.Values) {
        if (s.Gone) continue;
        if (s.Moving(now)) moving = true;
        else if (!s.On) {
          s.Gone = true;
          HideSlot(s);
          continue;
        }
        any = true;
      }
      if (!any) {
        idle.Stop();
        return false;
      }
      foreach (Slot s in slots.Values) {
        if (s.Gone) continue;
        if (s.Owner == IntPtr.Zero || !IsWindow(s.Owner)) s.Owner = s.OwnerTitle.Length > 0 ? FindWindow(null, s.OwnerTitle) : IntPtr.Zero;
        IntPtr owner = s.Owner;
        BRect wr;
        if (owner == IntPtr.Zero || !IsWindowVisible(owner) || !GetWindowRect(owner, out wr)) {
          HideSlot(s); // (looked at again in a moment)
          continue;
        }
        int ww = wr.R - wr.L, wh = wr.B - wr.T;
        // Exactly where the glass is now (Windows blurs a window's whole
        // rectangle, whatever shape it's given), cut off at the edges of the
        // widget's own window (so sliding away doesn't show it on another
        // screen) and at its clip rectangle.
        int x = (int)Math.Round(s.X.At(now)), y = (int)Math.Round(s.Y.At(now));
        int w = (int)Math.Round(s.W.At(now)), h = (int)Math.Round(s.H.At(now));
        int l = Math.Max(0, x), t = Math.Max(0, y), r = Math.Min(ww, x + w), b = Math.Min(wh, y + h);
        if (s.Clip) {
          l = Math.Max(l, s.CL); t = Math.Max(t, s.CT); r = Math.Min(r, s.CR); b = Math.Min(b, s.CB);
        }
        if (r - l < 2 || b - t < 2) {
          HideSlot(s);
          continue;
        }
        if (s.Form == null) s.Form = new BlurForm();
        IntPtr fh = s.Form.Handle; // (made here, on this thread)
        // (once it has come to rest, it's drawn once more, in full: some
        // screens showed a stale, stretched blur until something redrew it)
        bool stopped = s.WasMoving && !s.Moving(now);
        s.WasMoving = s.Moving(now);
        if (stopped && s.Visible) RedrawWindow(fh, IntPtr.Zero, IntPtr.Zero, 0x1 | 0x4 | 0x80 | 0x100);
        s.Form.SetRound(s.Radius > 0);
        string shape = (wr.L + l) + "," + (wr.T + t) + "," + (r - l) + "," + (b - t);
        bool resized = s.LastShape.Length == 0 || !s.LastShape.EndsWith("," + (r - l) + "," + (b - t));
        if (!BlurForm.CanRound && s.Radius > 0 && resized) {
          // (Windows 10 doesn't round windows: try a rounded shape there)
          int rr = Math.Min(s.Radius, Math.Min(r - l, b - t) / 2);
          SetWindowRgn(fh, CreateRoundRectRgn(0, 0, r - l + 1, b - t + 1, rr * 2, rr * 2), s.Visible); // the window owns the region afterwards
        }
        // right under the widget's window, and kept there
        if (!s.Visible || shape != s.LastShape || now - s.LastZ > 1000) {
          // no activate; don't reuse the old picture when it changes size
          // (Windows would stretch the old blur to the new size until it
          // drew it again: the "smeared" glass)
          uint flags = 0x10 | 0x100;
          if (!s.Visible) flags |= 0x40; // show
          SetWindowPos(fh, owner, wr.L + l, wr.T + t, r - l, b - t, flags);
          if (resized) RedrawWindow(fh, IntPtr.Zero, IntPtr.Zero, 0x1 | 0x4 | 0x80 | 0x100); // draw it again now, at its new size
          s.Visible = true;
          s.LastShape = shape;
          s.LastZ = now;
        }
      }
      return moving;
    }
  }

  public static class Confetti {
    class Piece {
      public float X, Y, Vx, Vy, W, H, Rot, Vrot, Flip, Vflip, Sway, Age;
      public int Color;
      public Rectangle Last;
    }
    static readonly Color[] palette = {
      Color.FromArgb(255, 69, 58), Color.FromArgb(255, 159, 10), Color.FromArgb(255, 214, 10),
      Color.FromArgb(50, 215, 75), Color.FromArgb(100, 210, 255), Color.FromArgb(10, 132, 255),
      Color.FromArgb(191, 90, 242), Color.FromArgb(255, 55, 95), Color.FromArgb(245, 245, 245)
    };
    static ConfettiForm form;
    static System.Windows.Forms.Timer timer;
    static readonly List<Piece> pieces = new List<Piece>();
    static readonly Random rnd = new Random();
    static Stopwatch clock;
    static double lastT;
    static Rectangle screen;
    static float unit = 1;

    public static void Burst() {
      UiThread.Invoke(() => {
        screen = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
        unit = Math.Max(1f, Math.Min(3f, screen.Height / 1080f));
        if (form == null) {
          form = new ConfettiForm();
          form.Bounds = new Rectangle(screen.X, screen.Y, screen.Width, screen.Height);
          SolidBrush[] brushes = new SolidBrush[palette.Length];
          for (int i = 0; i < palette.Length; i++) brushes[i] = new SolidBrush(palette[i]);
          SolidBrush clear = new SolidBrush(form.BackColor);
          form.Painter = (g, clip) => {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.None;
            g.FillRectangle(clear, clip);
            foreach (Piece p in pieces) {
              if (!p.Last.IntersectsWith(clip)) continue;
              g.FillPolygon(brushes[p.Color], Corners(p));
            }
          };
          form.Show();
          clock = Stopwatch.StartNew();
          lastT = 0;
          timer = new System.Windows.Forms.Timer();
          timer.Interval = 15;
          timer.Tick += (s, e) => Step();
          timer.Start();
        }
        Launch();
      });
    }

    static float R(float a, float b) { return a + (float)rnd.NextDouble() * (b - a); }

    static void Launch() {
      if (pieces.Count > 900) return;
      float h = screen.Height, w = screen.Width;
      for (int side = 0; side < 2; side++) {
        for (int i = 0; i < 90; i++) {
          Piece p = new Piece();
          bool left = side == 0;
          p.X = left ? R(0, 30 * unit) : w - R(0, 30 * unit);
          p.Y = h + R(0, 20 * unit);
          // up and in towards the middle, fanned out
          double ang = R(52, 82) * Math.PI / 180;
          float speed = h * R(1.15f, 1.75f);
          p.Vx = (float)(Math.Cos(ang) * speed) * (left ? 1 : -1) * R(0.55f, 0.95f);
          p.Vy = -(float)(Math.Sin(ang) * speed);
          p.W = R(5, 9) * unit;
          p.H = R(9, 15) * unit;
          if (rnd.Next(5) == 0) { p.H = p.W; } // a few squares
          p.Rot = R(0, 6.28f);
          p.Vrot = R(-7, 7);
          p.Flip = R(0, 6.28f);
          p.Vflip = R(5, 13);
          p.Sway = R(0, 6.28f);
          p.Color = rnd.Next(palette.Length);
          p.Last = Rectangle.Empty;
          pieces.Add(p);
        }
      }
    }

    static PointF[] Corners(Piece p) {
      float hw = p.W / 2, hh = Math.Max(0.6f * unit, p.H / 2 * Math.Abs((float)Math.Cos(p.Flip)));
      float c = (float)Math.Cos(p.Rot), s = (float)Math.Sin(p.Rot);
      float ox = p.X - screen.X, oy = p.Y - screen.Y;
      return new PointF[] {
        new PointF(ox + (-hw * c - -hh * s), oy + (-hw * s + -hh * c)),
        new PointF(ox + (hw * c - -hh * s), oy + (hw * s + -hh * c)),
        new PointF(ox + (hw * c - hh * s), oy + (hw * s + hh * c)),
        new PointF(ox + (-hw * c - hh * s), oy + (-hw * s + hh * c))
      };
    }

    static void Step() {
      double t = clock.Elapsed.TotalSeconds;
      float dt = (float)Math.Min(0.05, t - lastT);
      lastT = t;
      float h = screen.Height;
      float g = h * 1.55f;
      for (int i = pieces.Count - 1; i >= 0; i--) {
        Piece p = pieces[i];
        p.Age += dt;
        // gravity, air (pieces flutter down slowly once the burst is spent)
        p.Vy += g * dt;
        float drag = (float)Math.Pow(0.18, dt);
        p.Vx *= drag;
        if (p.Vy > 0) {
          float fall = h * 0.16f;
          p.Vy = Math.Min(p.Vy, fall + (p.Vy - fall) * drag);
        }
        p.Sway += dt * 3.2f;
        p.X += (p.Vx + (float)Math.Sin(p.Sway) * h * 0.035f * Math.Min(1, p.Age)) * dt;
        p.Y += p.Vy * dt;
        p.Rot += p.Vrot * dt;
        p.Flip += p.Vflip * dt;
        Rectangle now = Bounds(p);
        if (!p.Last.IsEmpty) form.Invalidate(p.Last);
        if (p.Y - p.H > screen.Bottom + 10 * unit || p.Age > 9) {
          pieces.RemoveAt(i);
          continue;
        }
        form.Invalidate(now);
        p.Last = now;
      }
      if (pieces.Count == 0) {
        timer.Stop();
        timer.Dispose();
        timer = null;
        form.Close();
        form.Dispose();
        form = null;
      }
    }

    static Rectangle Bounds(Piece p) {
      int r = (int)Math.Ceiling(Math.Max(p.W, p.H) / 2 + 2);
      return new Rectangle((int)(p.X - screen.X) - r, (int)(p.Y - screen.Y) - r, r * 2, r * 2);
    }
  }

  /* ---------- the system tray, read by us ----------
     Apps put their tray icons up by sending messages to the taskbar's
     window ("Shell_TrayWnd"). Like Zebar's tray watcher, a hidden window
     with that name sits in front of the real one, notes every icon and
     passes every message on to the real taskbar. Unlike it, an icon only
     counts as changed when its picture or text really changes: some apps
     re-send the same icon dozens of times a second, and Zebar forwarded
     every one of those (with every icon's picture) to the menu bar.
     Based on Zebar's systray-util (glzr-io/zebar, GPL-3.0). */
  public static class Tray {
    delegate IntPtr WndProcFn(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WndClass {
      public uint style; public IntPtr lpfnWndProc; public int cbClsExtra; public int cbWndExtra;
      public IntPtr hInstance; public IntPtr hIcon; public IntPtr hCursor; public IntPtr hbrBackground;
      public string lpszMenuName; public string lpszClassName;
    }
    [StructLayout(LayoutKind.Sequential)] struct IconInfo { public bool fIcon; public int x; public int y; public IntPtr hbmMask; public IntPtr hbmColor; }
    [StructLayout(LayoutKind.Sequential)] struct BitmapObj { public int bmType, bmWidth, bmHeight, bmWidthBytes; public ushort bmPlanes, bmBitsPixel; public IntPtr bmBits; }
    [StructLayout(LayoutKind.Sequential)] struct Pt { public int X, Y; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassW(ref WndClass c);
    [DllImport("user32.dll")] static extern bool ChangeWindowMessageFilterEx(IntPtr h, uint msg, uint action, IntPtr info);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowExW(uint ex, string cls, string name, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern UIntPtr SetTimer(IntPtr h, UIntPtr id, uint ms, IntPtr fn);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool SendNotifyMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessageW(string name);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Pt p);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(uint pid);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr icon, out IconInfo info);
    [DllImport("gdi32.dll", EntryPoint = "GetObjectW")] static extern int GetObjectBitmap(IntPtr h, int size, out BitmapObj bm);
    [DllImport("gdi32.dll")] static extern int GetDIBits(IntPtr dc, IntPtr bmp, uint start, uint lines, byte[] bits, IntPtr info, uint usage);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string name);

    class Icon {
      public string Id;
      public string Key; // stays the same between restarts (see KeyOf)
      public long Hwnd;
      public uint Uid;
      public string Guid;
      public string Tip = "";
      public uint Callback;
      public uint Version;
      public uint IconHandle;
      public string Img; // picture hash
      public bool Visible = true;
    }

    static readonly object lk = new object();
    static readonly List<Icon> icons = new List<Icon>();
    static readonly Dictionary<string, string> pics = new Dictionary<string, string>(); // hash -> data URL
    static int version = 1;
    static IntPtr spy = IntPtr.Zero;
    static IntPtr realTray = IntPtr.Zero;
    static WndProcFn procRef = Proc; // keep the callback alive
    public static volatile string Status = "not started";
    public static volatile int Messages = 0;

    public static bool Running { get { return spy != IntPtr.Zero; } }

    public static void Start() {
      if (spy != IntPtr.Zero) return;
      UiThread.Invoke(() => {
        try {
          WndClass c = new WndClass();
          c.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(procRef);
          c.hInstance = GetModuleHandleW(null);
          c.lpszClassName = "Shell_TrayWnd";
          c.style = 0x0002 | 0x0001; // redraw on resize, like the real one
          RegisterClassW(ref c); // fails harmlessly if already registered
          spy = CreateWindowExW(0x80 | 0x40000 | 0x8, "Shell_TrayWnd", "Shell_TrayWnd", 0x00CF0000,
            unchecked((int)0x80000000), unchecked((int)0x80000000), unchecked((int)0x80000000), unchecked((int)0x80000000),
            IntPtr.Zero, IntPtr.Zero, c.hInstance, IntPtr.Zero);
          if (spy == IntPtr.Zero) { Status = "could not create the tray window"; return; }
          // Running as administrator, Windows would block apps with normal
          // rights from telling us about their icons: let those messages in.
          if (Win.SelfElevated()) {
            ChangeWindowMessageFilterEx(spy, 0x004A, 1, IntPtr.Zero); // WM_COPYDATA
            uint created = RegisterWindowMessageW("TaskbarCreated");
            if (created != 0) ChangeWindowMessageFilterEx(spy, created, 1, IntPtr.Zero);
          }
          // keep ahead of the real taskbar, which apps look up by name
          SetTimer(spy, new UIntPtr(1), 100, IntPtr.Zero);
          Status = "running";
        } catch (Exception e) {
          Status = "failed: " + e.Message;
          spy = IntPtr.Zero;
        }
      });
      if (spy != IntPtr.Zero) Refresh();
    }

    // ask every app to put its tray icons up again (like after Explorer restarts)
    public static void Refresh() {
      uint m = RegisterWindowMessageW("TaskbarCreated");
      if (m != 0) SendNotifyMessageW(new IntPtr(0xffff), m, IntPtr.Zero, IntPtr.Zero);
    }

    // Explorer's own taskbar window (never another program's stand-in)
    static IntPtr RealTray() {
      if (realTray != IntPtr.Zero && IsWindow(realTray)) return realTray;
      realTray = IntPtr.Zero;
      IntPtr h = IntPtr.Zero;
      for (int i = 0; i < 20; i++) {
        h = FindWindowExW(IntPtr.Zero, h, "Shell_TrayWnd", null);
        if (h == IntPtr.Zero) break;
        if (h == spy) continue;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        string path = Win.PathOf(pid);
        if (path != null && Path.GetFileName(path).Equals("explorer.exe", StringComparison.OrdinalIgnoreCase)) {
          realTray = h;
          break;
        }
      }
      return realTray;
    }

    static IntPtr Forward(IntPtr h, uint msg, IntPtr w, IntPtr l) {
      IntPtr real = RealTray();
      if (real == IntPtr.Zero) return DefWindowProcW(h, msg, w, l);
      if (msg > 0x400) {
        PostMessageW(real, msg, w, l);
        return DefWindowProcW(h, msg, w, l);
      }
      return SendMessageW(real, msg, w, l);
    }

    static IntPtr Proc(IntPtr h, uint msg, IntPtr w, IntPtr l) {
      try {
        if (msg == 0x0113) { // WM_TIMER
          SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
          return IntPtr.Zero;
        }
        if (msg == 0x004A && l != IntPtr.Zero) { // WM_COPYDATA
          long kind = Marshal.ReadIntPtr(l, 0).ToInt64();
          int size = Marshal.ReadInt32(l, IntPtr.Size);
          IntPtr data = Marshal.ReadIntPtr(l, IntPtr.Size * 2);
          if (kind == 1 && data != IntPtr.Zero && size >= 32) {
            Messages++;
            try { OnTrayMessage(data, size); } catch (Exception) { }
            return Forward(h, msg, w, l);
          }
          if (kind == 3 && data != IntPtr.Zero && size >= 8) {
            // an app asking where its icon is: answer with the cursor
            int which = Marshal.ReadInt32(data, 4);
            Pt p;
            if (!GetCursorPos(out p)) return Forward(h, msg, w, l);
            if (which == 1) return new IntPtr(Pack(p.X, p.X));
            if (which == 2) return new IntPtr(Pack(p.Y + 1, p.Y + 1));
            return IntPtr.Zero;
          }
          return Forward(h, msg, w, l);
        }
        if (msg == 0x001C || msg == 0x0111 || msg >= 0x0400) return Forward(h, msg, w, l);
      } catch (Exception) { }
      return DefWindowProcW(h, msg, w, l);
    }

    static int Pack(int low, int high) { return (low & 0xffff) | (high << 16); }

    static string ReadText(IntPtr data, int offset, int maxChars, int size) {
      int avail = Math.Min(maxChars, (size - offset) / 2);
      if (avail <= 0) return "";
      StringBuilder sb = new StringBuilder();
      for (int i = 0; i < avail; i++) {
        char ch = (char)Marshal.ReadInt16(data, offset + i * 2);
        if (ch == '\0') break;
        if (ch != '\r') sb.Append(ch);
      }
      return sb.ToString();
    }

    // Shell_NotifyIcon's message: magic, NIM_* message, then the icon data
    // (in its 32-bit layout, starting at byte 8)
    static void OnTrayMessage(IntPtr d, int size) {
      uint nim = (uint)Marshal.ReadInt32(d, 4);
      if (nim > 4 || nim == 3) return;
      const int b = 8;
      uint hwnd = (uint)Marshal.ReadInt32(d, b + 4);
      uint uid = (uint)Marshal.ReadInt32(d, b + 8);
      uint flags = (uint)Marshal.ReadInt32(d, b + 12);
      uint callback = (uint)Marshal.ReadInt32(d, b + 16);
      uint hicon = (uint)Marshal.ReadInt32(d, b + 20);
      string tip = (flags & 4) != 0 ? ReadText(d, b + 24, 128, size) : null;
      uint state = size >= b + 284 ? (uint)Marshal.ReadInt32(d, b + 280) : 0;
      uint ver = size >= b + 804 ? (uint)Marshal.ReadInt32(d, b + 800) : 0;
      string guid = null;
      if ((flags & 0x20) != 0 && size >= b + 952) {
        byte[] g = new byte[16];
        Marshal.Copy(new IntPtr(d.ToInt64() + b + 936), g, 0, 16);
        Guid gg = new Guid(g);
        if (gg != Guid.Empty) guid = gg.ToString();
      }
      bool visible = (state & 1) == 0;

      lock (lk) {
        Icon found = null;
        if (guid != null) found = icons.Find(x => x.Guid == guid);
        if (found == null && hwnd != 0) found = icons.Find(x => x.Hwnd == hwnd && x.Uid == uid);

        if (nim == 2) { // NIM_DELETE
          if (found != null) { icons.Remove(found); version++; }
          return;
        }
        bool isNew = found == null;
        if (isNew) {
          if (guid == null && hwnd == 0) return; // can't tell which icon it is
          found = new Icon();
          found.Id = guid ?? (hwnd.ToString(CultureInfo.InvariantCulture) + ":" + uid.ToString(CultureInfo.InvariantCulture));
          found.Guid = guid;
          icons.Add(found);
        }
        bool changed = isNew;
        if (hwnd != 0) { found.Hwnd = hwnd; found.Uid = uid; }
        if ((flags & 1) != 0) found.Callback = callback;
        // (the version only comes with NIM_SETVERSION: in NIM_ADD / NIM_MODIFY
        // the same field is the old balloon timeout, which isn't a version)
        if (nim == 4 && ver <= 4) found.Version = ver;
        if (tip != null && tip != found.Tip) { found.Tip = tip; changed = true; }
        if (found.Visible != visible) { found.Visible = visible; changed = true; }
        if ((flags & 2) != 0 && hicon != 0 && hicon != found.IconHandle) {
          found.IconHandle = hicon;
          string hash = PictureOf(new IntPtr((long)hicon));
          if (hash != null && hash != found.Img) { found.Img = hash; changed = true; }
        }
        if (changed) version++;
      }
    }

    // turns an icon into a picture; returns its hash (the picture is kept
    // once per distinct look)
    static string PictureOf(IntPtr hicon) {
      IconInfo info;
      if (!GetIconInfo(hicon, out info)) return null;
      try {
        if (info.hbmColor == IntPtr.Zero) return PictureFallback(hicon);
        BitmapObj bm;
        if (GetObjectBitmap(info.hbmColor, Marshal.SizeOf(typeof(BitmapObj)), out bm) == 0) return null;
        int w = bm.bmWidth, ht = Math.Abs(bm.bmHeight);
        if (w <= 0 || ht <= 0 || w > 512 || ht > 512) return null;
        byte[] color = new byte[w * ht * 4];
        byte[] mask = new byte[w * ht * 4];
        IntPtr bi = Marshal.AllocHGlobal(40 + 1024);
        IntPtr dc = GetDC(IntPtr.Zero);
        try {
          for (int i = 0; i < 40 + 1024; i++) Marshal.WriteByte(bi, i, 0);
          Marshal.WriteInt32(bi, 0, 40);
          Marshal.WriteInt32(bi, 4, w);
          Marshal.WriteInt32(bi, 8, -ht); // top-down
          Marshal.WriteInt16(bi, 12, 1);
          Marshal.WriteInt16(bi, 14, 32);
          if (GetDIBits(dc, info.hbmColor, 0, (uint)ht, color, bi, 0) == 0) return null;
          bool haveMask = info.hbmMask != IntPtr.Zero && GetDIBits(dc, info.hbmMask, 0, (uint)ht, mask, bi, 0) != 0;
          // old-style icons have no alpha at all: the mask says what's see-through
          bool noAlpha = true;
          for (int i = 3; i < color.Length; i += 4) if (color[i] != 0) { noAlpha = false; break; }
          if (noAlpha)
            for (int i = 0; i < w * ht; i++) color[i * 4 + 3] = (byte)(haveMask && mask[i * 4] == 255 ? 0 : 255);
        } finally {
          ReleaseDC(IntPtr.Zero, dc);
          Marshal.FreeHGlobal(bi);
        }
        // hash of the pixels: same look = same hash, whatever the handle
        ulong hsh = 14695981039346656037UL;
        for (int i = 0; i < color.Length; i++) { hsh ^= color[i]; hsh *= 1099511628211UL; }
        string key = w + "x" + ht + "-" + hsh.ToString("x16");
        if (!pics.ContainsKey(key)) {
          using (Bitmap img = new Bitmap(w, ht, System.Drawing.Imaging.PixelFormat.Format32bppArgb)) {
            System.Drawing.Imaging.BitmapData bd = img.LockBits(new Rectangle(0, 0, w, ht), System.Drawing.Imaging.ImageLockMode.WriteOnly, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
            try {
              for (int y = 0; y < ht; y++) Marshal.Copy(color, y * w * 4, new IntPtr(bd.Scan0.ToInt64() + (long)y * bd.Stride), w * 4);
            } finally {
              img.UnlockBits(bd);
            }
            pics[key] = ToDataUrl(img);
          }
        }
        return key;
      } catch (Exception) {
        return null;
      } finally {
        if (info.hbmColor != IntPtr.Zero) DeleteObject(info.hbmColor);
        if (info.hbmMask != IntPtr.Zero) DeleteObject(info.hbmMask);
      }
    }

    static string PictureFallback(IntPtr hicon) {
      using (System.Drawing.Icon ic = System.Drawing.Icon.FromHandle(hicon))
      using (Bitmap img = ic.ToBitmap()) {
        string url = ToDataUrl(img);
        ulong hsh = 14695981039346656037UL;
        foreach (char ch in url) { hsh ^= ch; hsh *= 1099511628211UL; }
        string key = "m-" + hsh.ToString("x16");
        pics[key] = url;
        return key;
      }
    }

    static string ToDataUrl(Bitmap img) {
      using (MemoryStream ms = new MemoryStream()) {
        img.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
        return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
      }
    }

    /* What an icon is called for keeping it in its place: the id an app gives
       it (a GUID) if it has one, else its program and its number in that
       program ("steam.exe:1"). Its id is no good for that: it holds the
       window handle, which is new every time the app starts. */
    static string KeyOf(Icon x) {
      if (x.Key != null) return x.Key;
      if (!string.IsNullOrEmpty(x.Guid)) return x.Key = x.Guid.ToLowerInvariant();
      string exe = "";
      try { if (x.Hwnd != 0) exe = Win.OwnerExe(x.Hwnd); } catch (Exception) { }
      if (string.IsNullOrEmpty(exe)) return x.Id; // (not kept: looked at again next time)
      return x.Key = exe + ":" + x.Uid.ToString(CultureInfo.InvariantCulture);
    }

    // the icons for the menu bar: ids, tooltips and picture hashes (the
    // pictures themselves come separately, once each)
    public static string StateJson(int since) {
      lock (lk) {
        // forget icons whose app has gone away without saying so
        if (icons.RemoveAll(x => x.Hwnd != 0 && !IsWindow(new IntPtr(x.Hwnd))) > 0) version++;
        if (since == version) return "{\"ok\":true,\"v\":" + version + ",\"same\":true}";
        StringBuilder sb = new StringBuilder("{\"ok\":true,\"v\":" + version + ",\"icons\":[");
        bool first = true;
        HashSet<string> used = new HashSet<string>();
        foreach (Icon x in icons) {
          if (!x.Visible || x.Img == null) continue;
          used.Add(x.Img);
          if (!first) sb.Append(',');
          first = false;
          sb.Append("{\"id\":" + Json.Q(x.Id) + ",\"key\":" + Json.Q(KeyOf(x)) + ",\"tooltip\":" + Json.Q(x.Tip) + ",\"img\":" + Json.Q(x.Img) + "}");
        }
        // drop pictures nobody shows any more
        if (pics.Count > 64) {
          List<string> stale = new List<string>();
          foreach (string k in pics.Keys) if (!used.Contains(k)) stale.Add(k);
          foreach (string k in stale) pics.Remove(k);
        }
        return sb.Append("]}").ToString();
      }
    }

    public static string PicturesJson(string[] keys) {
      lock (lk) {
        StringBuilder sb = new StringBuilder("{");
        bool first = true;
        foreach (string k in keys) {
          string url;
          if (k == null || !pics.TryGetValue(k, out url)) continue;
          if (!first) sb.Append(',');
          first = false;
          sb.Append(Json.Q(k) + ":" + Json.Q(url));
        }
        return sb.Append("}").ToString();
      }
    }

    // left / right / middle / double click, hover enter / leave / move
    public static bool Act(string id, string action) {
      Icon x;
      lock (lk) x = icons.Find(i => i.Id == id);
      if (x == null || x.Hwnd == 0 || x.Callback == 0) return false;
      IntPtr hw = new IntPtr(x.Hwnd);
      if (!IsWindow(hw)) return false;
      bool click = action == "left" || action == "right" || action == "middle" || action == "double";
      if (click) {
        // let the app's menu come to the front (and close when you click away)
        keybd_event(0, 0, 0, UIntPtr.Zero);
        keybd_event(0, 0, 2, UIntPtr.Zero);
        uint pid;
        GetWindowThreadProcessId(hw, out pid);
        AllowSetForegroundWindow(pid);
      }
      uint[] msgs;
      if (action == "left") msgs = new uint[] { 0x0201, 0x0202 };
      else if (action == "double") msgs = new uint[] { 0x0203, 0x0202 };
      else if (action == "right") msgs = new uint[] { 0x0204, 0x0205 };
      else if (action == "middle") msgs = new uint[] { 0x0207, 0x0208 };
      else if (action == "enter") msgs = new uint[] { 0x02A1 };
      else if (action == "leave") msgs = new uint[] { 0x02A3 };
      else msgs = new uint[] { 0x0200 };
      if (click) {
        // (for the logs: which app, which button, how it's told)
        uint ap;
        GetWindowThreadProcessId(hw, out ap);
        string exe = "";
        try { exe = Path.GetFileName(Win.PathOf(ap) ?? ""); } catch (Exception) { }
        Pulse.Say("LOG:tray " + action + " click: " + exe + " (version " + x.Version + ", message 0x" + x.Callback.ToString("x") + ")");
      }
      foreach (uint m in msgs) Notify(x, m);
      if (x.Version >= 3) {
        uint extra = 0;
        if (action == "enter") extra = 0x0406; // NIN_POPUPOPEN
        else if (action == "leave") extra = 0x0407; // NIN_POPUPCLOSE
        else if (action == "left" || action == "double") extra = 0x0400; // NIN_SELECT
        else if (action == "right") extra = 0x007B; // WM_CONTEXTMENU
        if (extra != 0) Notify(x, extra);
      }
      return true;
    }

    static void Notify(Icon x, uint message) {
      long wp, lp;
      if (x.Version > 3) {
        Pt p;
        GetCursorPos(out p);
        wp = (uint)Pack(p.X, p.Y);
        lp = (uint)Pack((int)message, (int)x.Uid);
      } else {
        wp = x.Uid;
        lp = (uint)Pack((int)message, 0);
      }
      SendNotifyMessageW(new IntPtr(x.Hwnd), x.Callback, new IntPtr(wp), new IntPtr(lp));
    }
  }

  /* ---------- which app a window or shortcut belongs to ----------
     Windows groups taskbar buttons by "app ID" (AppUserModelID), which
     windows and Start/taskbar shortcuts both carry. Matching on it (and not
     only on the exe) is what makes File Explorer, Discord, Spotify from the
     Store and friends line up with their pinned icon. */
  public static class AppIds {
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
      [PreserveSig] int GetCount(out uint c);
      [PreserveSig] int GetAt(uint i, out PropKey k);
      [PreserveSig] int GetValue(ref PropKey k, out PropVariant v);
      [PreserveSig] int SetValue(ref PropKey k, ref PropVariant v);
      [PreserveSig] int Commit();
    }
    [StructLayout(LayoutKind.Sequential, Pack = 4)] struct PropKey { public Guid fmtid; public uint pid; }
    [StructLayout(LayoutKind.Explicit)] struct PropVariant {
      [FieldOffset(0)] public ushort vt;
      [FieldOffset(8)] public IntPtr p;
      [FieldOffset(16)] public long pad;
    }
    [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid iid, out IPropertyStore store);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHGetPropertyStoreFromParsingName(string path, IntPtr bc, int flags, ref Guid iid, out IPropertyStore store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant v);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetApplicationUserModelId(IntPtr process, ref uint len, StringBuilder id);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    delegate bool EnumProc(IntPtr h, IntPtr l);

    static Guid IID_PropertyStore = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    static PropKey AppIdKey = new PropKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    static readonly Dictionary<long, string> winCache = new Dictionary<long, string>();
    static readonly Dictionary<string, string> linkCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    static readonly object lk = new object();

    static string Read(IPropertyStore store) {
      if (store == null) return null;
      try {
        PropVariant v;
        PropKey k = AppIdKey;
        if (store.GetValue(ref k, out v) != 0) return null;
        string r = v.vt == 31 && v.p != IntPtr.Zero ? Marshal.PtrToStringUni(v.p) : null;
        PropVariantClear(ref v);
        return string.IsNullOrEmpty(r) ? null : r;
      } finally {
        Marshal.ReleaseComObject(store);
      }
    }

    static string ForProcess(uint pid) {
      IntPtr h = OpenProcess(0x1000, false, pid);
      if (h == IntPtr.Zero) return null;
      try {
        uint len = 260;
        StringBuilder sb = new StringBuilder((int)len);
        return GetApplicationUserModelId(h, ref len, sb) == 0 ? sb.ToString() : null;
      } catch (Exception) {
        return null;
      } finally {
        CloseHandle(h);
      }
    }

    public static string ForWindow(IntPtr h, uint pid) {
      long key = h.ToInt64();
      lock (lk) {
        string c;
        if (winCache.TryGetValue(key, out c)) return c;
      }
      string id = null;
      try {
        IPropertyStore store;
        if (SHGetPropertyStoreForWindow(h, ref IID_PropertyStore, out store) == 0) id = Read(store);
      } catch (Exception) { }
      // Store apps: the app ID of the process (or, inside ApplicationFrameHost,
      // of the real app's child window)
      if (id == null) id = ForProcess(pid);
      if (id == null) {
        uint host = pid;
        EnumChildWindows(h, (c, l) => {
          uint cp;
          GetWindowThreadProcessId(c, out cp);
          if (cp != host) {
            id = ForProcess(cp);
            if (id != null) return false;
          }
          return true;
        }, IntPtr.Zero);
      }
      lock (lk) {
        if (winCache.Count > 3000) winCache.Clear();
        winCache[key] = id;
      }
      return id;
    }

    public static string ForShortcut(string path) {
      if (string.IsNullOrEmpty(path)) return null;
      lock (lk) {
        string c;
        if (linkCache.TryGetValue(path, out c)) return c;
      }
      string id = null;
      try {
        IPropertyStore store;
        if (SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, 0, ref IID_PropertyStore, out store) == 0) id = Read(store);
      } catch (Exception) { }
      lock (lk) linkCache[path] = id;
      return id;
    }
  }

  /* ---------- bring what you opened to the front ----------
     Windows often won't let a newly started app come to the front if the
     program that started it isn't in front itself (and the dock and search
     never are). So after starting something, watch for its window for a
     few seconds and bring it forward, unless you've moved on to another
     app in the meantime. */
  /* ---------- the settings window ----------
     Zebar's widget windows can't bring themselves forward or be dragged
     (the window permissions aren't there), so the main top bar's helper
     does it for the settings window. Closing it only hides it: opening it
     again is instant and doesn't depend on Zebar starting a new window. */
  /* Pane Killer's own windows (settings, the welcome / what's new tour and
     feedback): shown, hidden and dragged for them, since Zebar's widget
     windows can't do that themselves. Only these titles. */
  public static class SettingsWin {
    public const string Title = "Pane Killer settings";
    public const string TourTitle = "Pane Killer tour";
    public const string FeedbackTitle = "Pane Killer feedback";
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out SRect r);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [StructLayout(LayoutKind.Sequential)] struct SRect { public int L, T, R, B; }
    static int x0, y0;

    public static bool Do(string what, int dx, int dy) { return Do(what, dx, dy, Title); }

    /* The windows have a fixed size (zpack.json), which doesn't fit every
       screen (a 1366 x 768 laptop at 125% has about 614 points of height):
       made smaller to fit the screen's work area, with a little room around,
       and moved back onto the screen if it's partly off it. The pages
       inside fit themselves to the window. */
    static void Fit(IntPtr h) {
      try {
        SRect r;
        if (!GetWindowRect(h, out r)) return;
        Native.Rect mon, work;
        int dpi;
        bool primary;
        if (!Native.MonitorOf(h, out mon, out work, out dpi, out primary)) return;
        int margin = 12 * dpi / 96;
        int availW = work.R - work.L - 2 * margin;
        int availH = work.B - work.T - 2 * margin;
        if (availW < 200 || availH < 200) return;
        int w = r.R - r.L, ht = r.B - r.T;
        int nw = Math.Min(w, availW), nh = Math.Min(ht, availH);
        int x = r.L, y = r.T;
        if (nw != w || nh != ht) {
          x = work.L + (work.R - work.L - nw) / 2;
          y = work.T + (work.B - work.T - nh) / 2;
        } else {
          x = Math.Max(work.L + margin, Math.Min(r.L, work.R - margin - nw));
          y = Math.Max(work.T + margin, Math.Min(r.T, work.B - margin - nh));
        }
        if (x != r.L || y != r.T || nw != w || nh != ht)
          SetWindowPos(h, IntPtr.Zero, x, y, nw, nh, 0x4 | 0x10); // no z-order, no activate
      } catch (Exception) { }
    }
    public static bool Do(string what, int dx, int dy, string title) {
      if (title != Title && title != TourTitle && title != FeedbackTitle) return false;
      IntPtr h = FindWindow(null, title);
      if (h == IntPtr.Zero) return false;
      switch (what) {
        case "show":
          Native.DisableClose(h);
          Fit(h);
          if (!IsWindowVisible(h)) {
            ShowWindow(h, 5); // SW_SHOW
            Backdrop.Replay(title); // its glass with it, not a moment later
          }
          Win.Activate(h.ToInt64());
          Backdrop.Refresh();
          return true;
        case "hide":
          ShowWindow(h, 0);
          return true;
        case "visible":
          return IsWindowVisible(h);
        case "dragstart": {
          SRect r;
          if (!GetWindowRect(h, out r)) return false;
          x0 = r.L;
          y0 = r.T;
          return true;
        }
        case "drag": {
          bool ok = SetWindowPos(h, IntPtr.Zero, x0 + dx, y0 + dy, 0, 0, 0x1 | 0x4 | 0x10); // no size, no z-order, no activate
          Backdrop.Refresh(); // its glass comes along at once
          return ok;
        }
      }
      return false;
    }
  }

  public static class Front {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);

    static HashSet<IntPtr> Current() {
      HashSet<IntPtr> set = new HashSet<IntPtr>();
      EnumWindows((h, l) => {
        if (Win.IsTaskbarWindow(h)) set.Add(h);
        return true;
      }, IntPtr.Zero);
      return set;
    }

    // in front, but not something you chose: the desktop, the taskbar, nothing
    static bool Neutral(IntPtr fg) {
      if (fg == IntPtr.Zero) return true;
      StringBuilder cls = new StringBuilder(64);
      GetClassName(fg, cls, 64);
      string c = cls.ToString();
      return c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd";
    }
    static bool IsWidget(IntPtr h) {
      if (h == IntPtr.Zero) return false;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      return Win.IsZebar(Win.PathOf(pid));
    }

    /* Opening an app from one of its notifications. The app decides which
       of its windows to show, but Windows usually won't let it come to the
       front (the click was in Pane Killer, not in the app). So it's allowed
       to, and if it still hasn't come forward after a moment, its window
       (a new one, if it opened one) is brought forward. Stops as soon as
       something else is in front: the app did it, or you moved on. */
    public static void ToApp(string aumid, Action launch) {
      HashSet<IntPtr> before = Current();
      IntPtr fgBefore = GetAncestor(GetForegroundWindow(), 3);
      keybd_event(0, 0, 0, UIntPtr.Zero);
      keybd_event(0, 0, 2, UIntPtr.Zero);
      AllowSetForegroundWindow(-1);
      launch();
      string exe = ExeHint(aumid);
      Thread t = new Thread(() => {
        try {
          int start = Environment.TickCount;
          while (unchecked(Environment.TickCount - start) < 5000) {
            Thread.Sleep(150);
            IntPtr fg = GetAncestor(GetForegroundWindow(), 3);
            if (fg != fgBefore && !IsWidget(fg) && !Neutral(fg)) return;
            if (unchecked(Environment.TickCount - start) < 600) continue; // its own chance first
            IntPtr pick = AppWindow(aumid, exe, before);
            if (pick == IntPtr.Zero) continue;
            Win.Activate(pick.ToInt64());
            return;
          }
        } catch (Exception) { }
      });
      t.IsBackground = true;
      t.Start();
    }
    // a program name to look for when windows don't say their app id
    // ("com.squirrel.Discord.Discord" -> "Discord", "Chrome" -> "Chrome")
    static string ExeHint(string aumid) {
      if (string.IsNullOrEmpty(aumid) || aumid.Contains("!")) return null;
      string last = aumid;
      int dot = last.LastIndexOf('.');
      if (dot >= 0 && dot < last.Length - 1) last = last.Substring(dot + 1);
      if (last.Equals("exe", StringComparison.OrdinalIgnoreCase)) last = Path.GetFileNameWithoutExtension(aumid);
      return last.Length > 1 ? last : null;
    }
    // the app's window: a new one it just opened, else its top one; with
    // no window of its own, any window that just opened
    static IntPtr AppWindow(string aumid, string exe, HashSet<IntPtr> before) {
      IntPtr fresh = IntPtr.Zero, top = IntPtr.Zero, anyFresh = IntPtr.Zero;
      EnumWindows((h, l) => {
        if (!Win.IsTaskbarWindow(h) || IsWidget(h)) return true;
        bool isNew = !before.Contains(h);
        if (isNew && anyFresh == IntPtr.Zero) anyFresh = h;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        bool mine = false;
        if (!string.IsNullOrEmpty(aumid)) {
          string id = AppIds.ForWindow(h, pid);
          mine = id != null && id.Equals(aumid, StringComparison.OrdinalIgnoreCase);
        }
        if (!mine && exe != null) {
          string path = Win.PathOf(pid);
          mine = path != null && Path.GetFileNameWithoutExtension(path).Equals(exe, StringComparison.OrdinalIgnoreCase);
        }
        if (mine) {
          // (EnumWindows goes from the top down)
          if (isNew && fresh == IntPtr.Zero) fresh = h;
          if (top == IntPtr.Zero) top = h;
        }
        return true;
      }, IntPtr.Zero);
      return fresh != IntPtr.Zero ? fresh : top != IntPtr.Zero ? top : anyFresh;
    }

    /* Open something (a web page, a Settings page, Task Manager…) and bring
       what it opens to the front. */
    public static void Open(string what) {
      After(() => Unelevated.Start(what, null, null));
    }
    public static void Open(string what, string args) {
      After(() => Unelevated.Start(what, args, null));
    }

    /* Open a folder in File Explorer (with one file in it selected, if
       `select` is given) and bring that window to the front, also when
       Explorer reuses a window it already had open for it. */
    public static void OpenFolder(string folder, string select) {
      if (string.IsNullOrEmpty(folder)) return;
      string full = folder.TrimEnd('\\', '/');
      string name = Path.GetFileName(full);
      if (string.IsNullOrEmpty(name)) name = full;
      string args = string.IsNullOrEmpty(select) ? "\"" + full + "\"" : "/select,\"" + select + "\"";
      After(() => Unelevated.Start("explorer.exe", args, null), h => IsExplorerAt(h, full, name));
    }
    // a File Explorer window showing that folder (its title is the folder's
    // name, or its whole path if Explorer is set to show that)
    static bool IsExplorerAt(IntPtr h, string full, string name) {
      StringBuilder cls = new StringBuilder(64);
      GetClassName(h, cls, 64);
      if (cls.ToString() != "CabinetWClass") return false;
      string t = Win.Title(h) ?? "";
      foreach (string want in new string[] { name, full }) {
        if (t.Equals(want, StringComparison.OrdinalIgnoreCase)) return true;
        if (t.StartsWith(want + " -", StringComparison.OrdinalIgnoreCase)) return true; // "logs - File Explorer"
        if (t.StartsWith(want + " and ", StringComparison.OrdinalIgnoreCase)) return true; // "logs and 2 more tabs"
      }
      return false;
    }

    public static void After(Action launch) { After(launch, null); }

    /* `existing`: when nothing new opens (the app reused a window it
       already had), the window to bring forward instead. */
    public static void After(Action launch, Func<IntPtr, bool> existing) {
      HashSet<IntPtr> before = Current();
      IntPtr fgBefore = GetForegroundWindow();
      keybd_event(0, 0, 0, UIntPtr.Zero);
      keybd_event(0, 0, 2, UIntPtr.Zero);
      AllowSetForegroundWindow(-1);
      launch();
      Thread t = new Thread(() => {
        try {
          HashSet<IntPtr> ours = new HashSet<IntPtr>();
          int start = Environment.TickCount;
          int doneAt = 0;
          IntPtr root = GetAncestor(fgBefore, 3);
          bool fromWidget = IsWidget(root); // launched from the search (it had the keyboard)
          bool left = false;                // the window in front has changed since
          IntPtr fallback = IntPtr.Zero;    // where Windows put the keyboard when the search closed
          while (unchecked(Environment.TickCount - start) < 15000) {
            Thread.Sleep(150);
            if (doneAt != 0 && unchecked(Environment.TickCount - doneAt) > 2500) return;
            IntPtr fg = GetAncestor(GetForegroundWindow(), 3);
            if (fg != root) left = true;
            if (fromWidget && left && fallback == IntPtr.Zero && !IsWidget(fg) && !ours.Contains(fg)) fallback = fg;
            // You opened the search or the dock (Win key, a click) after
            // launching: that's you choosing, so stop pulling the new app
            // forward (it used to grab the keyboard back from the search for
            // a couple of seconds, closing it again).
            if (IsWidget(fg) && (fg != root || left)) return;
            bool allowed = (fg == root && !left) || ours.Contains(fg) || Neutral(fg) ||
              (!fromWidget && fg == root) || (fromWidget && fg == fallback);
            IntPtr newest = IntPtr.Zero;
            EnumWindows((h, l) => {
              if (!before.Contains(h) && Win.IsTaskbarWindow(h)) {
                newest = h; // EnumWindows goes top-down: the first is the topmost new one
                return false;
              }
              return true;
            }, IntPtr.Zero);
            if (newest == IntPtr.Zero && existing != null && unchecked(Environment.TickCount - start) > 700) {
              // nothing new: an old window it reused
              EnumWindows((h, l) => {
                if (Win.IsTaskbarWindow(h) && existing(h)) {
                  newest = h;
                  return false;
                }
                return true;
              }, IntPtr.Zero);
            }
            if (newest == IntPtr.Zero) continue;
            ours.Add(newest);
            if (fg == newest) {
              if (doneAt == 0) doneAt = Environment.TickCount;
              continue;
            }
            if (!allowed) return; // you went somewhere else: leave it alone
            Win.Activate(newest.ToInt64());
            if (doneAt == 0) doneAt = Environment.TickCount;
          }
        } catch (Exception) { }
      });
      t.IsBackground = true;
      t.Start();
    }
  }

  /* ---------- still previews for the dock ----------
     Like Windows' own taskbar previews: a still picture of each window as it
     last looked on screen, kept for when it's minimized. The window in
     front is photographed every few seconds (and when it loses the front),
     so a window you minimize keeps its last look. */
  public static class Snaps {
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
    [StructLayout(LayoutKind.Sequential)] struct R { public int L, T, Rt, B; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmRect(IntPtr h, int attr, out R r, int size);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

    class Shot { public string Url; public int At; }
    static readonly Dictionary<long, Shot> shots = new Dictionary<long, Shot>();
    static readonly object lk = new object();
    static bool started = false;
    const int MaxW = 440, MaxH = 260;

    static bool Wanted(IntPtr h) {
      if (h == IntPtr.Zero || IsIconic(h) || !Win.IsTaskbarWindow(h)) return false;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      return !Win.IsZebar(Win.PathOf(pid));
    }

    public static void Start() {
      if (started) return;
      started = true;
      Thread t = new Thread(() => {
        IntPtr last = IntPtr.Zero;
        int lastShot = 0;
        while (true) {
          try {
            Thread.Sleep(500);
            IntPtr fg = GetAncestor(GetForegroundWindow(), 3);
            bool battery = false;
            try { battery = System.Windows.Forms.SystemInformation.PowerStatus.PowerLineStatus == System.Windows.Forms.PowerLineStatus.Offline; } catch (Exception) { }
            int every = battery ? 8000 : 4000;
            if (fg != last) {
              // the window that just lost the front still looks as you left it
              if (Wanted(last)) Take(last);
              last = fg;
              lastShot = 0;
            }
            if (Wanted(fg) && (lastShot == 0 || unchecked(Environment.TickCount - lastShot) > every)) {
              Take(fg);
              lastShot = Environment.TickCount;
            }
            Prune();
          } catch (Exception) { }
        }
      });
      t.IsBackground = true;
      t.Priority = ThreadPriority.BelowNormal;
      t.Start();
    }

    static int pruneAt = 0;
    static void Prune() {
      if (unchecked(Environment.TickCount - pruneAt) < 30000) return;
      pruneAt = Environment.TickCount;
      lock (lk) {
        List<long> dead = new List<long>();
        foreach (long k in shots.Keys) if (!IsWindow(new IntPtr(k))) dead.Add(k);
        foreach (long k in dead) shots.Remove(k);
      }
    }

    // photograph a window (on a side thread, so a frozen app can't hang us)
    static void Take(IntPtr h) {
      string url = null;
      Thread t = new Thread(() => { try { url = Capture(h); } catch (Exception) { } });
      t.IsBackground = true;
      t.Start();
      if (!t.Join(1200) || url == null) return;
      lock (lk) shots[h.ToInt64()] = new Shot { Url = url, At = Environment.TickCount };
    }

    static string Capture(IntPtr h) {
      if (IsHungAppWindow(h) || IsIconic(h)) return null;
      R wr;
      if (!GetWindowRect(h, out wr)) return null;
      int w = wr.Rt - wr.L, ht = wr.B - wr.T;
      if (w < 20 || ht < 20 || w > 12000 || ht > 12000) return null;
      R fr;
      Rectangle crop = new Rectangle(0, 0, w, ht);
      if (DwmRect(h, 9, out fr, 16) == 0) {
        Rectangle f = new Rectangle(fr.L - wr.L, fr.T - wr.T, fr.Rt - fr.L, fr.B - fr.T);
        f.Intersect(crop);
        if (f.Width > 10 && f.Height > 10) crop = f;
      }
      using (Bitmap full = new Bitmap(w, ht, System.Drawing.Imaging.PixelFormat.Format32bppArgb)) {
        using (Graphics g = Graphics.FromImage(full)) {
          IntPtr dc = g.GetHdc();
          bool ok;
          try { ok = PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }
          if (!ok) return null;
        }
        // all one colour = the app didn't draw for us (some games, DRM video)
        Color first = full.GetPixel(crop.X + crop.Width / 2, crop.Y + crop.Height / 2);
        bool same = true;
        for (int i = 1; i <= 7 && same; i++)
          for (int j = 1; j <= 7 && same; j++) {
            Color c = full.GetPixel(crop.X + crop.Width * i / 8, crop.Y + crop.Height * j / 8);
            if (Math.Abs(c.R - first.R) > 6 || Math.Abs(c.G - first.G) > 6 || Math.Abs(c.B - first.B) > 6) same = false;
          }
        if (same) return null;
        double k = Math.Min((double)MaxW / crop.Width, (double)MaxH / crop.Height);
        if (k > 1) k = 1;
        int tw = Math.Max(1, (int)Math.Round(crop.Width * k)), th = Math.Max(1, (int)Math.Round(crop.Height * k));
        using (Bitmap small = new Bitmap(tw, th, System.Drawing.Imaging.PixelFormat.Format24bppRgb)) {
          using (Graphics g = Graphics.FromImage(small)) {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
            g.DrawImage(full, new Rectangle(0, 0, tw, th), crop, GraphicsUnit.Pixel);
          }
          System.Drawing.Imaging.ImageCodecInfo jpeg = null;
          foreach (System.Drawing.Imaging.ImageCodecInfo ci in System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders())
            if (ci.MimeType == "image/jpeg") jpeg = ci;
          using (MemoryStream ms = new MemoryStream()) {
            if (jpeg != null) {
              System.Drawing.Imaging.EncoderParameters ep = new System.Drawing.Imaging.EncoderParameters(1);
              ep.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 84L);
              small.Save(ms, jpeg, ep);
            } else small.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
            return (jpeg != null ? "data:image/jpeg;base64," : "data:image/png;base64,") + Convert.ToBase64String(ms.ToArray());
          }
        }
      }
    }

    // pictures for the dock's preview cards: a fresh one for windows that
    // are open, the last one taken for minimized windows (null = none yet)
    public static string ForCards(long[] hwnds) {
      StringBuilder sb = new StringBuilder("{");
      bool firstItem = true;
      foreach (long hw in hwnds) {
        IntPtr h = new IntPtr(hw);
        if (Wanted(h)) Take(h);
        Shot s;
        lock (lk) shots.TryGetValue(hw, out s);
        if (!firstItem) sb.Append(',');
        firstItem = false;
        sb.Append(Json.Q(hw.ToString(CultureInfo.InvariantCulture)) + ":" + (s == null ? "null" : Json.Q(s.Url)));
      }
      return sb.Append("}").ToString();
    }
  }

  /* ---------- Windows key: open our search instead of Start ----------
     A tap of the Windows key on its own (no other key in between) is
     caught; Win+E, Win+D etc. keep working. A harmless unused key is
     slipped in before the release so Windows doesn't open Start.

     Windows hides keys pressed in administrator apps (Task Manager…) from
     normal programs like this one. For those, an optional catcher with
     administrator rights (winkey.ps1, installed once and started at
     sign-in) does the catching and signals us through a named event; while
     it runs, this one leaves the key to it. */
  public static class KeyHook {
    delegate IntPtr LowLevelProc(int code, IntPtr w, IntPtr l);
    [StructLayout(LayoutKind.Sequential)]
    struct KbdInfo { public uint vk; public uint scan; public uint flags; public uint time; public UIntPtr extra; }
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, LowLevelProc fn, IntPtr mod, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

    static LowLevelProc proc = Callback;
    static IntPtr hook = IntPtr.Zero;
    static bool winDown = false;
    static bool other = false;
    static bool deferred = false; // this press belongs to the admin catcher
    static bool altF4Blocked = false;
    static uint winVk = 0x5B;
    public static volatile uint ZebarPid = 0;
    public static volatile int Presses = 0;
    static EventWaitHandle signal;

    // true when the active window belongs to Zebar (any Pane Killer widget)
    static bool IsZebarForeground() {
      uint zp = ZebarPid;
      if (zp == 0) return false;
      IntPtr fg = GetForegroundWindow();
      if (fg == IntPtr.Zero) return false;
      uint pid;
      GetWindowThreadProcessId(fg, out pid);
      return pid == zp;
    }

    // the administrator catcher is running
    public static bool ElevatedRunning() {
      try {
        using (Mutex m = Mutex.OpenExisting(@"Local\PaneKillerElevatedHook")) return true;
      } catch (UnauthorizedAccessException) {
        return true; // there, just not ours to open
      } catch (Exception) {
        return false;
      }
    }

    public static bool Install() {
      if (ZebarPid == 0) {
        int pid = Native.ParentId();
        if (pid > 0) ZebarPid = (uint)pid;
      }
      // the admin catcher's way of saying "Windows key pressed"
      if (signal == null) {
        try {
          signal = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\PaneKillerWinKey");
          Thread t = new Thread(() => {
            while (true) {
              signal.WaitOne();
              Presses++;
              Pulse.Kick.Set();
              SearchFocus.OnKey();
            }
          });
          t.IsBackground = true;
          t.Start();
        } catch (Exception) { }
      }
      UiThread.Invoke(() => {
        if (hook == IntPtr.Zero) hook = SetWindowsHookEx(13, proc, GetModuleHandle(null), 0);
      });
      return hook != IntPtr.Zero;
    }

    public static void Uninstall() {
      UiThread.Invoke(() => {
        if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
        hook = IntPtr.Zero;
      });
    }

    static IntPtr Callback(int n, IntPtr w, IntPtr l) {
      if (n >= 0) {
        KbdInfo k = (KbdInfo)Marshal.PtrToStructure(l, typeof(KbdInfo));
        bool injected = (k.flags & 0x10) != 0;
        int msg = w.ToInt32();
        bool down = msg == 0x100 || msg == 0x104;
        bool up = msg == 0x101 || msg == 0x105;
        if (!injected) {
          // Stop Alt+F4 from closing any Pane Killer widget window.
          if (k.vk == 0x73) { // VK_F4
            bool alt = (k.flags & 0x20) != 0; // LLKHF_ALTDOWN
            if (down && alt && IsZebarForeground()) {
              altF4Blocked = true;
              return new IntPtr(1);
            }
            if (up && altF4Blocked) {
              altF4Blocked = false;
              return new IntPtr(1);
            }
          }
          if (k.vk == 0x5B || k.vk == 0x5C) {
            if (down) {
              if (!winDown) {
                winDown = true;
                other = false;
                winVk = k.vk;
                deferred = ElevatedRunning();
              }
            } else if (up && winDown) {
              winDown = false;
              if (!other && !deferred) {
                keybd_event(0xE8, 0, 0, UIntPtr.Zero);
                keybd_event(0xE8, 0, 2, UIntPtr.Zero);
                keybd_event((byte)winVk, 0, 2, UIntPtr.Zero);
                Presses++;
                Pulse.Kick.Set();
                SearchFocus.OnKey();
                return new IntPtr(1);
              }
            }
          } else if (winDown && down) {
            other = true;
          }
        }
      }
      return CallNextHookEx(hook, n, w, l);
    }
  }

  /* ---------- the search's keyboard focus ----------
     The moment the Windows key is tapped, the search window takes the
     keyboard itself (before its page has even heard about the key), so
     typing goes to the search straight away. The page's own "focus me" and
     "give the keyboard back" requests are answered right on the server
     thread too, so they never wait behind a slow command. */
  public static class SearchFocus {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    static readonly object lk = new object();
    static IntPtr prev = IntPtr.Zero; // what was in front before the search
    static int keyAt = 0;

    static IntPtr Mine() { return Server.Title == null ? IntPtr.Zero : FindWindow(null, Server.Title); }

    public static void OnKey() {
      keyAt = Environment.TickCount;
      ThreadPool.QueueUserWorkItem(_ => {
        try { Grab(); } catch (Exception) { }
      });
    }

    static void Grab() {
      IntPtr w = Mine();
      IntPtr fg = GetForegroundWindow();
      if (w == IntPtr.Zero || fg == w) return; // already in front: the key closes it
      lock (lk) { if (fg != IntPtr.Zero) prev = fg; }
      Win.Activate(w.ToInt64());
      int took = unchecked(Environment.TickCount - keyAt);
      bool got = GetForegroundWindow() == w;
      if (!got) Pulse.Say("LOG:Windows key: Windows didn't hand the keyboard to the search (in front: " + Native.ForegroundInfo() + ")");
      else if (took > 200) Pulse.Say("LOG:Windows key: the keyboard took " + took + " ms to arrive");
    }

    public static string FocusSelf(bool keep) {
      IntPtr w = Mine();
      if (w == IntPtr.Zero) return "{\"ok\":false}";
      IntPtr fg = GetForegroundWindow();
      if (fg != w) {
        lock (lk) { if (!keep && fg != IntPtr.Zero) prev = fg; }
        Win.Activate(w.ToInt64());
      }
      return "{\"ok\":true,\"front\":" + (GetForegroundWindow() == w ? "true" : "false") + "}";
    }

    public static string Restore() {
      IntPtr w = Mine();
      IntPtr fg = GetForegroundWindow();
      IntPtr p;
      lock (lk) { p = prev; prev = IntPtr.Zero; }
      if (p != IntPtr.Zero && IsWindow(p) && (fg == w || fg == IntPtr.Zero)) Win.Activate(p.ToInt64());
      return "{\"ok\":true}";
    }
  }

  /* ---------- whole-drive file index ----------
     Walks every fixed drive in the background (skipping system/junk
     folders), keeps names compactly in memory, saves them to disk so the
     next start is instant, and watches the drives for new files. */
  public static class FileIndex {
    /* Every file and folder name, kept compactly: all names back to back in
       one block of characters (instead of a separate text object for each,
       which cost several times the memory), plus, per name, where it starts,
       the folder it's in and whether it's a folder. A folder's full path is
       put together only when a result needs it. */
    class Data {
      public char[] Pool = new char[1 << 16];
      public int PoolLen;
      public int[] Start = new int[4096];   // name i is Pool[Start[i] .. Start[i + 1])
      public int[] Parent = new int[4096];  // the folder (index) the name is in
      public byte[] IsDir = new byte[4096];
      public int Count;
      public int[] DirEntry = new int[1024];  // folder -> its name (-1 for a drive)
      public int[] DirParent = new int[1024]; // folder -> the folder it's in (-1 for a drive)
      public int DirCount;
      public Dictionary<int, string> Roots = new Dictionary<int, string>(); // drives: "C:"

      int AddDirSlot(int entry, int parent) {
        if (DirCount == DirEntry.Length) {
          Array.Resize(ref DirEntry, DirCount * 2);
          Array.Resize(ref DirParent, DirCount * 2);
        }
        DirEntry[DirCount] = entry;
        DirParent[DirCount] = parent;
        return DirCount++;
      }
      public int AddRoot(string path) {
        int dir = AddDirSlot(-1, -1);
        Roots[dir] = path;
        return dir;
      }
      void Room(int chars) {
        if (Count + 2 >= Start.Length) {
          int n = Start.Length * 2;
          Array.Resize(ref Start, n);
          Array.Resize(ref Parent, n);
          Array.Resize(ref IsDir, n);
        }
        if (PoolLen + chars > Pool.Length) {
          int n = Pool.Length;
          while (PoolLen + chars > n) n *= 2;
          Array.Resize(ref Pool, n);
        }
      }
      // adds a name; for a folder, returns its folder index (else -1)
      public int Add(string name, int parentDir, bool isDir) {
        AddName(name, parentDir, isDir);
        return isDir ? AddDirSlot(Count - 1, parentDir) : -1;
      }
      public void AddName(string name, int parentDir, bool isDir) {
        Room(name.Length);
        Start[Count] = PoolLen;
        name.CopyTo(0, Pool, PoolLen, name.Length);
        PoolLen += name.Length;
        Start[Count + 1] = PoolLen;
        Parent[Count] = parentDir;
        IsDir[Count] = isDir ? (byte)1 : (byte)0;
        Count++;
      }
      public string Name(int i) { return new string(Pool, Start[i], Start[i + 1] - Start[i]); }
      public string DirPath(int dir, Dictionary<int, string> cache) {
        string r;
        if (cache != null && cache.TryGetValue(dir, out r)) return r;
        if (!Roots.TryGetValue(dir, out r)) {
          int up = DirParent[dir];
          r = (up >= 0 ? DirPath(up, cache) : "") + "\\" + Name(DirEntry[dir]);
        }
        if (cache != null) cache[dir] = r;
        return r;
      }
      // drop the spare room left from growing
      public void Trim() {
        Array.Resize(ref Pool, PoolLen);
        Array.Resize(ref Start, Count + 1);
        Array.Resize(ref Parent, Count);
        Array.Resize(ref IsDir, Count);
        Array.Resize(ref DirEntry, DirCount);
        Array.Resize(ref DirParent, DirCount);
      }
    }

    // gives the memory an old list used back to Windows
    static void Compact() {
      try {
        System.Runtime.GCSettings.LargeObjectHeapCompactionMode = System.Runtime.GCLargeObjectHeapCompactionMode.CompactOnce;
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
      } catch (Exception) { }
    }

    static Data data = new Data();
    static readonly object extraLock = new object();
    static List<string> extra = new List<string>(); // created since the last full scan
    public static volatile string Status = "idle";
    public static volatile int Count = 0;
    static List<FileSystemWatcher> watchers = new List<FileSystemWatcher>();

    static readonly HashSet<string> skipNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      "$Recycle.Bin", "System Volume Information", "$WinREAgent", "$WINDOWS.~BT", "$Windows.~WS",
      "Config.Msi", "Recovery", "node_modules", ".git", ".svn", "__pycache__", "Cache", "Code Cache",
      "GPUCache", "cache2", "CachedData", "ShaderCache", "DXCache", "WinSxS", "Temp", "Temporary Internet Files",
      "INetCache", "CrashDumps", "WER", "Packages"
    };

    static string CachePath() {
      string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RetroBar");
      Directory.CreateDirectory(dir);
      return Path.Combine(dir, "files.idx");
    }

    public static void Start() {
      Thread t = new Thread(() => {
        try {
          bool had = Load();
          if (had) Status = "ready";
          // A full scan reads every folder on every drive; it runs when the
          // saved list is over 6 hours old (live watching covers the rest).
          Compact();
          if (!had || NeedsRefresh(true)) Build();
          Watch();
        } catch (Exception e) {
          Status = "error: " + e.Message;
        }
      });
      t.IsBackground = true;
      t.Priority = ThreadPriority.BelowNormal;
      t.Start();
    }

    static bool Skip(string fullPath, string name) {
      if (skipNames.Contains(name)) return true;
      if (name.StartsWith("$")) return true;
      string lower = fullPath.ToLowerInvariant();
      if (lower.EndsWith(":\\windows")) return true;
      if (lower.EndsWith("\\appdata\\local\\microsoft")) return true;
      return false;
    }

    static volatile bool building = false;

    // set when a Start Menu shortcut appears, disappears or changes, so the
    // search's app list refreshes right away
    static volatile bool appsChanged = false;
    public static bool TakeAppsChanged() {
      bool c = appsChanged;
      appsChanged = false;
      return c;
    }

    static bool NeedsRefresh(bool atStart) {
      string cache = CachePath();
      if (!File.Exists(cache)) return true;
      double hours = (DateTime.Now - File.GetLastWriteTime(cache)).TotalHours;
      return hours >= 6;
    }

    /* Called about once a minute: refresh a stale list once you're plugged in. */
    public static void MaybeRefresh() {
      if (building || Status == "indexing" || Status == "refreshing") return;
      try { if (NeedsRefresh(false)) Rebuild(); } catch (Exception) { }
    }

    public static void Rebuild() {
      Thread t = new Thread(() => { try { Build(); } catch (Exception e) { Status = "error: " + e.Message; } });
      t.IsBackground = true;
      t.Priority = ThreadPriority.BelowNormal;
      t.Start();
    }

    public static void Build() {
      if (building) return;
      building = true;
      try { BuildCore(); } finally { building = false; }
    }

    static void BuildCore() {
      Status = data.Count > 0 ? "refreshing" : "indexing";
      Data d = new Data();
      foreach (DriveInfo drive in DriveInfo.GetDrives()) {
        try {
          if (drive.DriveType != DriveType.Fixed || !drive.IsReady) continue;
        } catch (Exception) { continue; }
        // folders still to look in: (folder index, full path)
        Stack<KeyValuePair<int, string>> stack = new Stack<KeyValuePair<int, string>>();
        string rootPath = drive.RootDirectory.FullName.TrimEnd('\\');
        stack.Push(new KeyValuePair<int, string>(d.AddRoot(rootPath), rootPath));
        while (stack.Count > 0) {
          KeyValuePair<int, string> top = stack.Pop();
          int di = top.Key;
          string dir = top.Value;
          string full = dir.Length == 2 ? dir + "\\" : dir;
          try {
            foreach (FileSystemInfo info in new DirectoryInfo(full).EnumerateFileSystemInfos()) {
              string name = info.Name;
              FileAttributes attrs = info.Attributes;
              bool isDir = (attrs & FileAttributes.Directory) != 0;
              if (isDir) {
                if ((attrs & FileAttributes.ReparsePoint) != 0) continue;
                string entry = full.TrimEnd('\\') + "\\" + name;
                if (Skip(entry, name)) continue;
                stack.Push(new KeyValuePair<int, string>(d.Add(name, di, true), entry));
              } else d.Add(name, di, false);
            }
          } catch (Exception) { }
          if (d.Count > Count) Count = d.Count;
        }
      }
      d.Trim();
      data = d;
      Count = d.Count;
      lock (extraLock) extra.Clear();
      Save(d);
      Status = "ready";
      Compact();
    }

    static void Save(Data d) {
      try {
        string tmp = CachePath() + ".tmp";
        using (FileStream fs = new FileStream(tmp, FileMode.Create))
        using (System.IO.Compression.GZipStream gz = new System.IO.Compression.GZipStream(fs, System.IO.Compression.CompressionMode.Compress))
        using (BinaryWriter w = new BinaryWriter(gz, Encoding.UTF8)) {
          w.Write(2);
          w.Write(d.Count);
          w.Write(d.PoolLen);
          byte[] buf = new byte[65536];
          for (int o = 0; o < d.PoolLen; o += 32768) {
            int c = Math.Min(32768, d.PoolLen - o);
            Buffer.BlockCopy(d.Pool, o * 2, buf, 0, c * 2);
            w.Write(buf, 0, c * 2);
          }
          for (int i = 0; i <= d.Count; i++) w.Write(d.Start[i]);
          for (int i = 0; i < d.Count; i++) w.Write(d.Parent[i]);
          w.Write(d.IsDir, 0, d.Count);
          w.Write(d.DirCount);
          for (int i = 0; i < d.DirCount; i++) { w.Write(d.DirEntry[i]); w.Write(d.DirParent[i]); }
          w.Write(d.Roots.Count);
          foreach (KeyValuePair<int, string> kv in d.Roots) { w.Write(kv.Key); w.Write(kv.Value); }
        }
        File.Copy(tmp, CachePath(), true);
        File.Delete(tmp);
      } catch (Exception) { }
    }

    static bool Load() {
      string p = CachePath();
      if (!File.Exists(p)) return false;
      bool old = false;
      try {
        Data d = new Data();
        using (FileStream fs = new FileStream(p, FileMode.Open, FileAccess.Read))
        using (System.IO.Compression.GZipStream gz = new System.IO.Compression.GZipStream(fs, System.IO.Compression.CompressionMode.Decompress))
        using (BinaryReader r = new BinaryReader(gz, Encoding.UTF8)) {
          int version = r.ReadInt32();
          if (version == 2) {
            int n = r.ReadInt32();
            int chars = r.ReadInt32();
            if (n < 0 || chars < 0) return false;
            d.Pool = new char[chars];
            int o = 0;
            while (o < chars) {
              int c = Math.Min(32768, chars - o);
              byte[] b = r.ReadBytes(c * 2);
              if (b.Length != c * 2) return false;
              Buffer.BlockCopy(b, 0, d.Pool, o * 2, b.Length);
              o += c;
            }
            d.PoolLen = chars;
            d.Start = new int[n + 1];
            for (int i = 0; i <= n; i++) d.Start[i] = r.ReadInt32();
            d.Parent = new int[n];
            for (int i = 0; i < n; i++) d.Parent[i] = r.ReadInt32();
            d.IsDir = r.ReadBytes(n);
            if (d.IsDir.Length != n) return false;
            d.Count = n;
            int nd = r.ReadInt32();
            d.DirEntry = new int[nd];
            d.DirParent = new int[nd];
            for (int i = 0; i < nd; i++) { d.DirEntry[i] = r.ReadInt32(); d.DirParent[i] = r.ReadInt32(); }
            d.DirCount = nd;
            int nr = r.ReadInt32();
            for (int i = 0; i < nr; i++) { int key = r.ReadInt32(); d.Roots[key] = r.ReadString(); }
          } else if (version == 1) {
            // the list as earlier versions saved it (each folder's full path,
            // then every name), turned into the compact layout
            old = true;
            int nd = r.ReadInt32();
            string[] dirs = new string[nd];
            for (int i = 0; i < nd; i++) dirs[i] = r.ReadString();
            d.DirEntry = new int[Math.Max(1, nd)];
            d.DirParent = new int[Math.Max(1, nd)];
            for (int i = 0; i < nd; i++) {
              d.DirEntry[i] = -1;
              d.DirParent[i] = -1;
              if (dirs[i].IndexOf('\\') < 0) d.Roots[i] = dirs[i];
            }
            d.DirCount = nd;
            int n = r.ReadInt32();
            int next = 0;
            for (int i = 0; i < n; i++) {
              string name = r.ReadString();
              int parent = r.ReadInt32();
              bool isDir = r.ReadBoolean();
              d.AddName(name, parent, isDir);
              if (isDir) {
                // (folders were listed in the same order as their names, with
                // each drive's own entry just before its contents)
                while (next < nd && d.Roots.ContainsKey(next)) next++;
                if (next < nd) { d.DirEntry[next] = i; d.DirParent[next] = parent; next++; }
              }
            }
            // checked against the saved paths; if anything is off, the list
            // is simply built again
            Dictionary<int, string> cache = new Dictionary<int, string>();
            for (int j = 0; j < nd; j += Math.Max(1, nd / 200)) {
              if (!string.Equals(d.DirPath(j, cache), dirs[j], StringComparison.Ordinal)) return false;
            }
            d.Trim();
          } else return false;
        }
        data = d;
        Count = d.Count;
      } catch (Exception) {
        return false;
      }
      if (old) Save(data);
      return true;
    }

    /* Live updates between scans, so new files show up right away, plugged
       in or not. Other drives are watched whole. On the Windows drive we watch
       everything except Windows' own folders and AppData, where caches and
       temp files churn constantly (those are picked up by the next scan). */
    static void Watch() {
      string sysDrive = Path.GetPathRoot(Environment.GetFolderPath(Environment.SpecialFolder.Windows)) ?? "C:\\";
      string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
      string usersDir = Path.GetDirectoryName(profile) ?? "";
      List<KeyValuePair<string, bool>> roots = new List<KeyValuePair<string, bool>>();
      Action<string, bool> add = (dir, sub) => {
        try { if (Directory.Exists(dir)) roots.Add(new KeyValuePair<string, bool>(dir, sub)); } catch (Exception) { }
      };
      foreach (DriveInfo drive in DriveInfo.GetDrives()) {
        try {
          if (drive.DriveType != DriveType.Fixed || !drive.IsReady) continue;
          string root = drive.RootDirectory.FullName;
          if (!root.Equals(sysDrive, StringComparison.OrdinalIgnoreCase)) { add(root, true); continue; }
          add(root, false); // files sitting right in C:\
          foreach (string d in Directory.GetDirectories(root)) {
            string n = Path.GetFileName(d);
            if (n.StartsWith("$") || skipNames.Contains(n)) continue;
            if (n.Equals("Windows", StringComparison.OrdinalIgnoreCase) || n.Equals("ProgramData", StringComparison.OrdinalIgnoreCase) || n.Equals("PerfLogs", StringComparison.OrdinalIgnoreCase)) continue;
            if (d.Equals(usersDir, StringComparison.OrdinalIgnoreCase)) continue; // your own folder is handled below
            if ((File.GetAttributes(d) & FileAttributes.ReparsePoint) != 0) continue;
            add(d, true); // Program Files, games folders, anything else you keep on C:
          }
          add(profile, false);
          foreach (string d in Directory.GetDirectories(profile)) {
            string n = Path.GetFileName(d);
            if (n.Equals("AppData", StringComparison.OrdinalIgnoreCase) || n.StartsWith(".") || n.StartsWith("$")) continue;
            if ((File.GetAttributes(d) & FileAttributes.ReparsePoint) != 0) continue;
            add(d, true);
          }
        } catch (Exception) { }
      }
      foreach (KeyValuePair<string, bool> r in roots) {
        try {
          FileSystemWatcher fw = new FileSystemWatcher(r.Key);
          fw.IncludeSubdirectories = r.Value;
          fw.InternalBufferSize = 32 * 1024;
          fw.NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName;
          fw.Created += (s, e) => AddExtra(e.FullPath);
          fw.Renamed += (s, e) => AddExtra(e.FullPath);
          fw.EnableRaisingEvents = true;
          watchers.Add(fw);
        } catch (Exception) { }
      }
      // Start Menu shortcuts (yours and everyone's): new apps appear at once
      string[] menus = {
        Environment.GetFolderPath(Environment.SpecialFolder.Programs),
        Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms)
      };
      foreach (string m in menus) {
        try {
          if (string.IsNullOrEmpty(m) || !Directory.Exists(m)) continue;
          FileSystemWatcher fw = new FileSystemWatcher(m);
          fw.IncludeSubdirectories = true;
          fw.NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite;
          FileSystemEventHandler changed = (s, e) => { appsChanged = true; AddExtra(e.FullPath); };
          fw.Created += changed;
          fw.Deleted += (s, e) => { appsChanged = true; };
          fw.Changed += (s, e) => { appsChanged = true; };
          fw.Renamed += (s, e) => { appsChanged = true; AddExtra(e.FullPath); };
          fw.EnableRaisingEvents = true;
          watchers.Add(fw);
        } catch (Exception) { }
      }
    }

    static void AddExtra(string path) {
      string lower = path.ToLowerInvariant();
      if (lower.Contains("\\appdata\\local\\") || lower.Contains("\\$recycle.bin") || lower.Contains("\\windows\\")) return;
      lock (extraLock) {
        extra.Add(path);
        if (extra.Count > 20000) extra.RemoveRange(0, 5000);
      }
    }

    static char Low(char c) {
      if (c < 128) return c >= 'A' && c <= 'Z' ? (char)(c + 32) : c;
      return char.ToLowerInvariant(c);
    }
    // does pool[from .. to) contain w (given in lower case), ignoring case?
    static bool Has(char[] pool, int from, int to, string w) {
      int wl = w.Length;
      if (wl == 0) return true;
      char f = w[0];
      for (int i = from, last = to - wl; i <= last; i++) {
        if (Low(pool[i]) != f) continue;
        int k = 1;
        while (k < wl && Low(pool[i + k]) == w[k]) k++;
        if (k == wl) return true;
      }
      return false;
    }

    /* Best matches for `query`: every word must appear in the name. */
    public static string Search(string query, int max) {
      string[] words = (query ?? "").Trim().Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
      if (words.Length == 0) return "[]";
      Data d = data;
      List<KeyValuePair<double, string>> best = new List<KeyValuePair<double, string>>();
      HashSet<string> seenPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      double worst = double.MaxValue;
      string q = string.Join(" ", words);

      Action<string, string, bool> consider = (name, full, isDir) => {
        foreach (string word in words) {
          if (name.IndexOf(word, StringComparison.OrdinalIgnoreCase) < 0) return;
        }
        double score = 0;
        if (name.Equals(q, StringComparison.OrdinalIgnoreCase)) score += 100;
        else if (name.StartsWith(q, StringComparison.OrdinalIgnoreCase)) score += 60;
        else if (name.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0) score += 30;
        string ext = Path.GetExtension(name);
        if (Path.GetFileNameWithoutExtension(name).Equals(q, StringComparison.OrdinalIgnoreCase)) score += 40;
        score -= name.Length * 0.15;
        score -= full.Length * 0.02;
        string lf = full.ToLowerInvariant();
        if (lf.Contains("\\users\\")) score += 12;
        if (lf.Contains("\\desktop\\") || lf.Contains("\\documents\\") || lf.Contains("\\downloads\\") || lf.Contains("\\pictures\\") || lf.Contains("\\videos\\") || lf.Contains("\\music\\")) score += 10;
        if (lf.Contains("\\appdata\\") || lf.Contains("\\program files") || lf.Contains("\\programdata\\")) score -= 8;
        if (ext.Equals(".dll", StringComparison.OrdinalIgnoreCase) || ext.Equals(".tmp", StringComparison.OrdinalIgnoreCase)) score -= 25;
        if (best.Count >= max && score <= worst) return;
        if (!seenPaths.Add(full)) return;
        string json = "{\"name\":" + Json.Q(name) + ",\"path\":" + Json.Q(full) + ",\"dir\":" + (isDir ? "true" : "false") + "}";
        best.Add(new KeyValuePair<double, string>(score, full + "\u0001" + json));
        if (best.Count > max) {
          best.Sort((a, b) => b.Key.CompareTo(a.Key));
          best.RemoveAt(best.Count - 1);
        }
        worst = double.MaxValue;
        if (best.Count >= max) foreach (KeyValuePair<double, string> kv in best) worst = Math.Min(worst, kv.Key);
      };

      string[] recent;
      lock (extraLock) recent = extra.ToArray();
      foreach (string p in recent) {
        string nm = Path.GetFileName(p);
        // cheap name check first; only look at the disk for possible matches
        if (nm.IndexOf(words[0], StringComparison.OrdinalIgnoreCase) < 0) continue;
        bool dirHit = Directory.Exists(p);
        if (dirHit || File.Exists(p)) consider(nm, p, dirHit);
      }
      // (names are checked where they lie, without making a copy of each;
      // only matches become text)
      string[] lw = new string[words.Length];
      for (int wi = 0; wi < words.Length; wi++) lw[wi] = words[wi].ToLowerInvariant();
      Dictionary<int, string> dirCache = new Dictionary<int, string>();
      char[] pool = d.Pool;
      int[] starts = d.Start;
      int n = d.Count;
      for (int i = 0; i < n; i++) {
        int ns = starts[i], ne = starts[i + 1];
        bool all = true;
        for (int wj = 0; wj < lw.Length && all; wj++) all = Has(pool, ns, ne, lw[wj]);
        if (!all) continue;
        string name = d.Name(i);
        int parent = d.Parent[i];
        consider(name, (parent >= 0 ? d.DirPath(parent, dirCache) : "") + "\\" + name, d.IsDir[i] != 0);
      }
      best.Sort((a, b) => b.Key.CompareTo(a.Key));
      StringBuilder sb = new StringBuilder("[");
      int written = 0;
      foreach (KeyValuePair<double, string> kv in best) {
        int cut = kv.Value.IndexOf('\u0001');
        string fp = kv.Value.Substring(0, cut);
        // skip things deleted since the last scan
        try { if (!File.Exists(fp) && !Directory.Exists(fp)) continue; } catch (Exception) { }
        if (written > 0) sb.Append(',');
        sb.Append(kv.Value.Substring(cut + 1));
        written++;
      }
      return sb.Append(']').ToString();
    }
  }

  /* ---------- shell helpers for search results ---------- */
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
  class FileOpenDialogCom { }

  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOpenDialogSlots {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint count, IntPtr specs);
    void SetFileTypeIndex(uint index);
    void GetFileTypeIndex(out uint index);
    void Advise(IntPtr sink, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint options);
    void GetOptions(out uint options);
    void SetDefaultFolder([MarshalAs(UnmanagedType.Interface)] IShellItemNamed item);
    void SetFolder([MarshalAs(UnmanagedType.Interface)] IShellItemNamed item);
    void GetFolder([MarshalAs(UnmanagedType.Interface)] out IShellItemNamed item);
    void GetCurrentSelection([MarshalAs(UnmanagedType.Interface)] out IShellItemNamed item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetResult([MarshalAs(UnmanagedType.Interface)] out IShellItemNamed item);
  }

  public static class ShellOps {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemNamed item);

    /* Windows' own "choose a folder" window (the modern one). "" = cancelled. */
    public static string PickFolder(string start) {
      string result = "";
      UiThread.Invoke(() => {
        object dlg = null;
        try {
          dlg = new FileOpenDialogCom();
          IFileOpenDialogSlots d = (IFileOpenDialogSlots)dlg;
          uint opts;
          d.GetOptions(out opts);
          d.SetOptions(opts | 0x20 | 0x40 | 0x800); // pick folders, file system only, path must exist
          d.SetTitle("Choose a folder");
          if (!string.IsNullOrEmpty(start) && Directory.Exists(start)) {
            try {
              IShellItemNamed si;
              SHCreateItemFromParsingName(start, IntPtr.Zero, new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), out si);
              d.SetFolder(si);
            } catch (Exception) { }
          }
          using (System.Windows.Forms.Form owner = new System.Windows.Forms.Form()) {
            owner.TopMost = true;
            owner.ShowInTaskbar = false;
            owner.Opacity = 0;
            owner.Show();
            Win.Activate(owner.Handle.ToInt64()); // (to the front, so the dialog opens in front)
            if (d.Show(owner.Handle) == 0) {
              IShellItemNamed item;
              d.GetResult(out item);
              string path;
              if (item.GetDisplayName(0x80058000, out path) == 0 && path != null) result = path; // SIGDN_FILESYSPATH
            }
          }
        } catch (Exception) {
        } finally {
          if (dlg != null) try { Marshal.ReleaseComObject(dlg); } catch (Exception) { }
        }
      });
      return result;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ShellExecuteInfo {
      public int cbSize; public uint fMask; public IntPtr hwnd;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpVerb;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpFile;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpParameters;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpDirectory;
      public int nShow; public IntPtr hInstApp; public IntPtr lpIDList;
      [MarshalAs(UnmanagedType.LPWStr)] public string lpClass;
      public IntPtr hkeyClass; public uint dwHotKey; public IntPtr hIcon; public IntPtr hProcess;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool ShellExecuteEx(ref ShellExecuteInfo info);
    [DllImport("user32.dll")] static extern bool LockWorkStation();
    [DllImport("powrprof.dll")] static extern bool SetSuspendState(bool hibernate, bool force, bool disableWake);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

    /* Open with a verb: "open", "runas" (as administrator), "properties". */
    public static bool Run(string path, string verb) {
      ShellExecuteInfo i = new ShellExecuteInfo();
      i.cbSize = Marshal.SizeOf(typeof(ShellExecuteInfo));
      i.fMask = 0x0000000C | 0x00000400; // INVOKEIDLIST | NOASYNC-ish flags
      i.lpVerb = string.IsNullOrEmpty(verb) ? null : verb;
      i.lpFile = path;
      i.nShow = 1;
      // A harmless synthetic key press lets what we start come to the front.
      keybd_event(0, 0, 0, UIntPtr.Zero);
      keybd_event(0, 0, 2, UIntPtr.Zero);
      bool ok = false;
      if (Win.SelfElevated() && verb != "runas" && verb != "properties") {
        // as administrator: hand it to Explorer so it starts with normal rights
        Front.After(() => {
          try { Unelevated.Run(path, null, null, string.IsNullOrEmpty(verb) ? null : verb); ok = true; } catch (Exception) { ok = false; }
        });
        return ok;
      }
      Front.After(() => { ok = ShellExecuteEx(ref i); });
      return ok;
    }

    public static void Copy(string text) {
      UiThread.Invoke(() => {
        try { System.Windows.Forms.Clipboard.SetText(text ?? ""); } catch (Exception) { }
      });
    }

    /* File picker for the "custom entry" form. */
    public static string PickFile(string filter) {
      string result = "";
      UiThread.Invoke(() => {
        using (System.Windows.Forms.OpenFileDialog d = new System.Windows.Forms.OpenFileDialog()) {
          d.Filter = string.IsNullOrEmpty(filter) ? "All files|*.*" : filter;
          d.CheckFileExists = true;
          using (System.Windows.Forms.Form owner = new System.Windows.Forms.Form()) {
            owner.TopMost = true;
            owner.ShowInTaskbar = false;
            owner.Opacity = 0;
            owner.Show();
            Win.Activate(owner.Handle.ToInt64()); // (to the front, so the dialog opens in front)
            if (d.ShowDialog(owner) == System.Windows.Forms.DialogResult.OK) result = d.FileName;
          }
        }
      });
      return result;
    }

    public static void Power(string action) {
      switch (action) {
        case "lock": LockWorkStation(); break;
        case "sleep": SetSuspendState(false, false, false); break;
        case "hibernate": SetSuspendState(true, false, false); break;
        case "restart": Process.Start("shutdown.exe", "/r /t 0"); break;
        case "shutdown": Process.Start("shutdown.exe", "/s /t 0"); break;
        case "signout": Process.Start("shutdown.exe", "/l"); break;
      }
    }
  }

  /* ---------- Pulse: the helper's heartbeat, built to sleep ----------
     Replaces the PowerShell loop that woke 25-50 times a second. It watches
     the cursor quickly only while the mouse is moving, slows right down when
     it's still, and hears about windows, notifications and the Windows key
     from Windows itself instead of asking over and over. */
  public static class Pulse {
    // where the dock is on screen (set by the dock; 0 = not known yet)
    public static volatile int DockBL, DockBR, DockNL, DockNR, DockNT;
    public static void SetDock(int bl, int br, int nl, int nr, int nt) {
      DockBL = bl; DockBR = br; DockNL = nl; DockNR = nr; DockNT = nt;
    }
    // where the top bar's pill is on screen (set by the bar; 0 = not known
    // yet): only the top edge right around it brings the bar down
    public static volatile int TopL, TopR;
    // how far down from the top of the screen still counts as "near" the
    // bar (physical px): the bar says (its height grows with its scale)
    public static volatile int BarNear = 90;
    public static void SetTop(int l, int r) { TopL = l; TopR = r; }
    public static void SetBarNear(int px) { if (px > 0) BarNear = Math.Max(90, Math.Min(2000, px)); }
    // the widget's own window: its screen is the one watched (each screen
    // has its own top bar; the main screen until the window is known)
    public static IntPtr Widget = IntPtr.Zero;
    static System.Drawing.Rectangle ScreenNow() {
      Native.Rect m, w; int dpi; bool primary;
      if (Widget != IntPtr.Zero && Native.MonitorOf(Widget, out m, out w, out dpi, out primary))
        return new System.Drawing.Rectangle(m.L, m.T, m.R - m.L, m.B - m.T);
      return System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    delegate void WinEventProc(IntPtr hook, uint ev, IntPtr h, int idObject, int idChild, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint thread, uint flags);

    // Wakes the loop early (the Windows key, a notification, a window change)
    public static readonly AutoResetEvent Kick = new AutoResetEvent(false);
    static volatile bool keepTaskbarHidden = false;
    public static void SetTaskbarHidden(bool on) {
      keepTaskbarHidden = on;
      if (on) { FindTaskbars(); HideTaskbarsNow(); }
      Kick.Set();
    }

    public static bool TaskbarHidden { get { return keepTaskbarHidden; } }

    static void HideTaskbarsNow() {
      List<IntPtr> list = taskbars;
      foreach (IntPtr h in list) if (IsWindowVisible(h)) ShowWindow(h, 0);
    }
    static volatile bool winsDirty = false;
    static volatile bool notifDirty = false;
    static long notifAt = 0;
    static WinEventProc winEventProc; // kept alive so it isn't garbage collected
    static FileSystemWatcher notifWatcher;
    static readonly object outLock = new object();
    static string mode;

    // the helper's log file (set by helper.ps1); "LOG:" lines go there
    public static string LogFile = null;
    public static void Say(string s) {
      if (LogFile != null && s != null && s.StartsWith("LOG:")) {
        lock (outLock) {
          try {
            // past half a megabyte the log starts over (the last one is kept as .old)
            FileInfo fi = new FileInfo(LogFile);
            if (fi.Exists && fi.Length > 524288) {
              File.Copy(LogFile, LogFile + ".old", true);
              File.WriteAllText(LogFile, "");
            }
            File.AppendAllText(LogFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) + " [" + Process.GetCurrentProcess().Id + "] " + s.Substring(4) + "\r\n");
          } catch (Exception) { }
        }
        return;
      }
      lock (outLock) {
        try { Console.Out.WriteLine(s); Console.Out.Flush(); } catch (Exception) { }
      }
    }

    static long Now() { return Environment.TickCount & 0x7fffffffL; }

    public static void Start(string m) {
      mode = m;
      if (mode == "dock") {
        // the dock always keeps the Windows taskbar away (the dock's
        // "taskbar" command can still switch this off)
        keepTaskbarHidden = true;
        FindTaskbars();
      }
      if (mode == "dock") HookWindows();
      if (mode == "notify") WatchNotifications();
      Thread t = new Thread(Loop);
      t.IsBackground = true;
      t.Start();
    }

    /* dock: Windows tells us when windows open, close, show, hide or get
       renamed; we just flag it and the dock refreshes once. */
    static void HookWindows() {
      winEventProc = (hook, ev, h, idObject, idChild, thread, time) => {
        if (idObject != 0 || idChild != 0) return; // whole windows only
        if (ev == 0x8002 && keepTaskbarHidden && taskbars.Contains(h)) {
          ShowWindow(h, 0); // Windows just showed its taskbar: tuck it away again
          return;
        }
        if (ev != 0x8001 && h != IntPtr.Zero && GetAncestor(h, 2) != h) return; // top-level only
        winsDirty = true;
      };
      try {
        UiThread.Invoke(() => {
          const uint outOfContext = 0x0000 | 0x0002; // out of context, skip our own process
          SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, winEventProc, 0, 0, outOfContext); // foreground
          SetWinEventHook(0x0016, 0x0017, IntPtr.Zero, winEventProc, 0, 0, outOfContext); // minimize start/end
          SetWinEventHook(0x8000, 0x8003, IntPtr.Zero, winEventProc, 0, 0, outOfContext); // create/destroy/show/hide
          SetWinEventHook(0x800C, 0x800C, IntPtr.Zero, winEventProc, 0, 0, outOfContext); // title change
        });
      } catch (Exception) { }
    }

    /* notify: the notification database file changes when a toast arrives. */
    static void WatchNotifications() {
      try {
        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft\\Windows\\Notifications");
        notifWatcher = new FileSystemWatcher(dir, "wpndatabase.db*");
        notifWatcher.NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.FileName;
        FileSystemEventHandler h = (s, e) => { notifDirty = true; notifAt = Now(); Kick.Set(); };
        notifWatcher.Changed += h;
        notifWatcher.Created += h;
        notifWatcher.EnableRaisingEvents = true;
        notifWatchOk = true;
      } catch (Exception e) { Say("LOG:can't watch the notification database (" + e.Message + "); checking it every 15 s instead"); }
    }
    static bool notifWatchOk = false;
    static long lastNotifSig = 0;
    static string notifSig = null;

    static readonly Dictionary<string, string> appNames = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    static string AppName(IntPtr h) {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid == 0) return "";
      string path = Win.PathOf(pid);
      if (!string.IsNullOrEmpty(path)) {
        string n;
        if (appNames.TryGetValue(path, out n)) return n;
        n = Path.GetFileNameWithoutExtension(path);
        try {
          string d = FileVersionInfo.GetVersionInfo(path).FileDescription;
          if (!string.IsNullOrEmpty(d) && d.Trim().Length > 0) n = d.Trim();
        } catch (Exception) { }
        if (appNames.Count > 300) appNames.Clear();
        appNames[path] = n;
        return n;
      }
      try { return Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { return ""; }
    }

    static List<IntPtr> taskbars = new List<IntPtr>();
    // Every top-level taskbar window. (FindWindow only returns the first
    // one, and Windows keeps re-showing another one, so use the full list.)
    static void FindTaskbars() {
      taskbars = Win.TaskbarWindows();
    }

    static void Loop() {
      string lastZone = "", lastApp = "", lastLang = "";
      IntPtr lastFg = IntPtr.Zero;
      POINT lastP = new POINT();
      long lastMove = 0, lastLangCheck = 0, lastTaskbarFind = 0, lastWins = 0, lastIndexCheck = Now();
      long lastGameCheck = 0;
      int lastGame = -1;
      int lastPresses = KeyHook.Presses;
      System.Drawing.Rectangle screen = ScreenNow();
      long lastScreen = Now();
      bool cursorModes = mode == "bar" || mode == "dock";
      bool loggedError = false;

      while (true) {
        long now = Now();
        try {
          if (mode == "search") {
            int pr = KeyHook.Presses;
            if (pr != lastPresses) { lastPresses = pr; Say("WINKEY"); }
            if (now - lastIndexCheck > 60000) { lastIndexCheck = now; FileIndex.MaybeRefresh(); }
          }

          if (mode == "notify" && notifDirty && now - notifAt >= 250) {
            notifDirty = false;
            Say("NOTIF");
          }
          // (and look at the database itself: see Notifs.Signature)
          if (mode == "notify" && now - lastNotifSig >= 1500) {
            lastNotifSig = now;
            string sig = null;
            try { sig = Notifs.Signature(); } catch (Exception) { }
            if (sig != null && sig != notifSig) {
              bool first = notifSig == null;
              notifSig = sig;
              if (!first) { notifAt = now; Say("NOTIF"); }
            }
          }
          // (no file watcher: look every 15 s instead)
          if (mode == "notify" && !notifWatchOk && now - notifAt >= 15000) {
            notifAt = now;
            Say("NOTIF");
          }

          if (cursorModes) {
            if (now - lastScreen > 1500) { lastScreen = now; screen = ScreenNow(); }
            POINT p;
            if (GetCursorPos(out p)) {
              if (p.X != lastP.X || p.Y != lastP.Y) { lastMove = now; lastP = p; }
              string zone = "out";
              if (mode == "bar") {
                if (p.X >= screen.Left && p.X < screen.Right && p.Y >= screen.Top) {
                  // only the top edge around the pill opens the bar (the
                  // middle stretch until the bar has said where the pill is),
                  // so the rest stays free for tabs and window buttons
                  int edgeL = screen.Left + screen.Width * 18 / 100, edgeR = screen.Left + screen.Width * 82 / 100;
                  int tl = TopL, tr = TopR;
                  if (tr > tl && tl >= screen.Left - 50 && tr <= screen.Right + 50) { edgeL = tl; edgeR = tr; }
                  if (p.Y <= screen.Top + 1 && p.X >= edgeL && p.X <= edgeR) zone = "top";
                  else if (p.Y < screen.Top + BarNear) zone = "near";
                }
              } else {
                DesktopCorner.Track(p.X, p.Y, screen, lastGame == 1, now);
                if (p.X >= screen.Left && p.X < screen.Right && p.Y < screen.Bottom) {
                  if (DockBR > DockBL) {
                    // only the edge under the dock brings it up; "near" is the
                    // dock's own neighbourhood (leaving it puts the dock away)
                    if (p.Y >= screen.Bottom - 2 && p.X >= DockBL - 4 && p.X <= DockBR + 4) zone = "bottom";
                    else if (p.X >= DockNL && p.X <= DockNR && p.Y >= DockNT) zone = "near";
                  } else {
                    if (p.Y >= screen.Bottom - 2) zone = "bottom"; else if (p.Y >= screen.Bottom - 320) zone = "near";
                  }
                }
              }
              // a game in front: the screen's edges don't bring out the bar or
              // the dock (flicking the mouse to the edge mid-game shouldn't)
              if (lastGame == 1 && (zone == "top" || zone == "bottom")) zone = "near";
              if (zone != lastZone) { lastZone = zone; Say("ZONE:" + zone); }
            }

            IntPtr fg = GetForegroundWindow();
            if (fg != lastFg) {
              lastFg = fg;
              Win.TrackForeground();
              if (mode == "bar" && fg != IntPtr.Zero) {
                string n = AppName(fg);
                if (n.Length > 0 && n != lastApp) { lastApp = n; Say("APP:" + n); }
              }
              lastLangCheck = 0; // the layout belongs to the window in front
            }
            // (looked at again at once when another window comes to the front)
            if (now - lastGameCheck > 1000 || lastLangCheck == 0) {
              lastGameCheck = now;
              int g = 0;
              try { g = Game.Check() ? 1 : 0; } catch (Exception) { }
              if (g != lastGame) {
                lastGame = g;
                Say("GAME:" + g);
                if (mode != "bar") Say("LOG:game in front: " + (g == 1 ? Game.LastName : "no"));
              }
            }
            if (mode == "bar" && now - lastLangCheck > 400) {
              lastLangCheck = now;
              long hkl = Win.CurrentLayout();
              string lang = Win.LayoutCode(hkl) + "|" + hkl;
              if (lang != lastLang) { lastLang = lang; Say("LANG:" + lang); }
            }
          }

          if (mode == "dock") {
            if (keepTaskbarHidden) {
              if (now - lastTaskbarFind > 3000 || taskbars.Count == 0) { lastTaskbarFind = now; FindTaskbars(); }
              HideTaskbarsNow();
            }
            if (winsDirty && now - lastWins >= 250) {
              winsDirty = false;
              lastWins = now;
              Say("WINS");
            }
          }
        } catch (Exception e) {
          if (!loggedError) { loggedError = true; Say("LOG:pulse error: " + e.Message); }
        }

        // How long to rest: quick while the mouse is moving, slow when it's still.
        int rest;
        if (!cursorModes) rest = 10000; // search / notify: woken by events
        else if (now - lastMove < 1200) rest = 30;
        else if (lastZone != "out") rest = 60;
        else rest = 120;
        if (mode == "dock" && winsDirty) rest = Math.Min(rest, 260);
        if (mode == "notify" && notifDirty) rest = 260;
        Kick.WaitOne(rest);
      }
    }
  }

  /* ---------- screen brightness (built-in laptop screens) ----------
     Read and set through Windows' display-brightness interface; Windows
     tells us when it changes (brightness keys, Action Center), so the bar
     never has to keep asking. */
  public static class Brightness {
    static System.Management.ManagementObject setter;
    static System.Management.ManagementEventWatcher watcher;
    static readonly object gate = new object();

    public static int Get() {
      try {
        using (var q = new System.Management.ManagementObjectSearcher("root\\WMI", "SELECT CurrentBrightness FROM WmiMonitorBrightness WHERE Active=TRUE")) {
          foreach (System.Management.ManagementObject o in q.Get()) return Convert.ToInt32(o["CurrentBrightness"]);
        }
      } catch (Exception) { }
      return -1; // no adjustable screen (e.g. an external monitor)
    }

    public static bool Set(int level) {
      level = Math.Max(0, Math.Min(100, level));
      lock (gate) {
        for (int attempt = 0; attempt < 2; attempt++) {
          try {
            if (setter == null) {
              using (var q = new System.Management.ManagementObjectSearcher("root\\WMI", "SELECT * FROM WmiMonitorBrightnessMethods WHERE Active=TRUE")) {
                foreach (System.Management.ManagementObject o in q.Get()) { setter = o; break; }
              }
            }
            if (setter == null) return false;
            setter.InvokeMethod("WmiSetBrightness", new object[] { (uint)0, (byte)level });
            return true;
          } catch (Exception) {
            setter = null; // stale (screen changed); look it up again
          }
        }
      }
      return false;
    }

    // Runs on its own background thread: setting up the Windows listener can
    // stall on PowerShell's main thread, and must never hold anything up.
    public static void Watch() {
      Thread t = new Thread(WatchCore);
      t.IsBackground = true;
      t.SetApartmentState(ApartmentState.MTA);
      t.Start();
    }

    static void WatchCore() {
      Pulse.Say("BRIGHT:" + Get());
      try {
        watcher = new System.Management.ManagementEventWatcher(
          new System.Management.ManagementScope("root\\WMI"),
          new System.Management.EventQuery("SELECT * FROM WmiMonitorBrightnessEvent"));
        watcher.EventArrived += (s, e) => {
          try { Pulse.Say("BRIGHT:" + Convert.ToInt32(e.NewEvent["Brightness"])); } catch (Exception) { }
        };
        watcher.Start();
      } catch (Exception e) {
        Pulse.Say("LOG:brightness changes won't show live: " + e.Message);
      }
    }
  }

  /* ---------- blackout ----------
     Black smoke rolls in from the edges of every screen until it's pure
     black, on top of everything (on an OLED that's the same as the screen
     being off). A left click (or Esc) makes the smoke drift away again.
     "Stay awake" also stops Windows from sleeping or turning the screen off
     until then. */
  public static class Blackout {
    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    const uint ES_CONTINUOUS = 0x80000000, ES_SYSTEM_REQUIRED = 0x1, ES_DISPLAY_REQUIRED = 0x2;

    static readonly List<SmokeForm> forms = new List<SmokeForm>();
    static System.Windows.Forms.Timer keepOnTop;
    static bool cursorHidden = false;
    public static volatile bool Active = false;
    public static volatile bool Awake = false;

    public static void Start(bool stayAwake) {
      Dimmer.CancelNow();
      UiThread.Invoke(() => {
        foreach (SmokeForm f in forms.ToArray()) f.Kill();
        forms.Clear();
        Active = true;
        Awake = stayAwake;
        SetThreadExecutionState(stayAwake ? (ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED) : ES_CONTINUOUS);
        // a new random direction every time (shared by all screens)
        Random pick = new Random();
        double angle = pick.NextDouble() * Math.PI * 2;
        foreach (System.Windows.Forms.Screen sc in System.Windows.Forms.Screen.AllScreens) {
          SmokeForm f = null;
          try {
            f = new SmokeForm(sc.Bounds, angle, pick.Next(1, 100000));
            forms.Add(f);
            f.Show();
            f.Play(true);
          } catch (Exception ex) {
            // never leave you without a blackout: fall back to plain black
            Pulse.Say("LOG:smoke failed, using plain black: " + ex.GetType().Name + ": " + ex.Message + " @ " + Where(ex));
            try {
              if (f != null) { forms.Remove(f); f.Kill(); }
              SmokeForm plain = new SmokeForm(sc.Bounds, angle, 1);
              plain.Plain = true;
              forms.Add(plain);
              plain.Show();
              plain.Play(true);
            } catch (Exception ex2) {
              Pulse.Say("LOG:plain blackout failed too: " + ex2.GetType().Name + ": " + ex2.Message + " @ " + Where(ex2));
            }
          }
        }
        if (forms.Count > 0) forms[0].Activate();
        if (!cursorHidden) { System.Windows.Forms.Cursor.Hide(); cursorHidden = true; }
        // other always-on-top windows (like our own bar) can climb back
        // over us, so stay at the very top
        keepOnTop = new System.Windows.Forms.Timer();
        keepOnTop.Interval = 1000;
        keepOnTop.Tick += (s, e) => {
          foreach (SmokeForm f in forms.ToArray()) {
            try { if (!f.IsDisposed) SetWindowPos(f.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); } catch (Exception) { }
          }
        };
        keepOnTop.Start();
      });
      Pulse.Say("LOG:blackout on" + (stayAwake ? " (stay awake)" : ""));
      Pulse.Say("BLACKOUT:on");
    }

    // smoke drifts away, then cleans up; called on the UI thread
    internal static void End() {
      if (!Active) return;
      Active = false;
      SetThreadExecutionState(ES_CONTINUOUS); // sleep and screen-off allowed again
      Awake = false;
      if (cursorHidden) { System.Windows.Forms.Cursor.Show(); cursorHidden = false; }
      if (keepOnTop != null) { keepOnTop.Stop(); keepOnTop.Dispose(); keepOnTop = null; }
      foreach (SmokeForm f in forms.ToArray()) f.Play(false);
      Pulse.Say("BLACKOUT:off");
    }

    public static void Stop() {
      try { UiThread.Invoke(() => End()); } catch (Exception) { }
    }

    internal static void Forget(SmokeForm f) { forms.Remove(f); }

    // first line of the stack trace, for the log
    internal static string Where(Exception e) {
      string st = e.StackTrace ?? "";
      int n = st.IndexOf('\n');
      return (n > 0 ? st.Substring(0, n) : st).Trim();
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct NativePoint { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    internal struct BlendFunc { public byte BlendOp; public byte BlendFlags; public byte SourceConstantAlpha; public byte AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)]
    internal struct BitmapInfo { public NativeBitmapInfoHeader bmiHeader; public uint bmiColors; }

    /* One screen's worth of smoke: a layered window we paint ourselves, so
       every pixel can be partly see-through while the smoke rolls in. */
    internal class SmokeForm : System.Windows.Forms.Form {
      [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref NativePoint dst, ref NativeSize size, IntPtr hdcSrc, ref NativePoint src, uint key, ref BlendFunc blend, uint flags);
      [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
      [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
      [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
      [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
      [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
      [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
      [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);

      const int CELL = 6;          // smoke is drawn in 6px blocks (retro, and cheap)
            const double IN_SECONDS = 2.4, OUT_SECONDS = 1.2;
      const double P_MIN = -0.22, P_MAX = 1.25; // coverage: nothing .. everything

      readonly int W, H, cw, ch;
      readonly float[] soft;       // how soft the smoke is there (wispy .. dense)
      readonly float[] grid;       // smoke density at each grid point, this frame
      readonly float dirX, dirY;   // which way the smoke travels
      readonly float aspect, half, ox, oy;
      const float SC = 1f / 38f;   // noise scale per grid cell
      readonly float[] tex;        // tileable noise for the billowing
      const int TEX = 64;
      int[] pixels;
      IntPtr memDC = IntPtr.Zero, dib = IntPtr.Zero, oldBmp = IntPtr.Zero, bits = IntPtr.Zero;
      System.Windows.Forms.Timer frame;
      readonly Stopwatch clock = new Stopwatch();
      bool forward;
      double p = P_MIN, fromP, toP, duration, startT;
      bool finished = false;
      bool reported = false;
      int frames = 0;
      double renderMs = 0, firstMs = -1, slowestMs = 0;
      public bool Plain = false; // no smoke: straight to black / straight away

      public SmokeForm(System.Drawing.Rectangle bounds, double angle, int seed) {
        FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
        StartPosition = System.Windows.Forms.FormStartPosition.Manual;
        Bounds = bounds;
        ShowInTaskbar = false;
        TopMost = true;
        KeyPreview = true;
        W = Math.Max(1, bounds.Width);
        H = Math.Max(1, bounds.Height);
        dirX = (float)Math.Cos(angle);
        dirY = (float)Math.Sin(angle);

        Random rnd = new Random(seed);
        tex = new float[TEX * TEX];
        for (int i = 0; i < tex.Length; i++) tex[i] = (float)rnd.NextDouble();

        // grid points every CELL px (one extra so the edges can blend)
        cw = W / CELL + 2;
        ch = H / CELL + 2;
        grid = new float[cw * ch];
        soft = new float[cw * ch];
        aspect = (float)H / W;
        half = 0.5f * Math.Abs(dirX) + 0.5f * aspect * Math.Abs(dirY);
        ox = seed % 17;
        oy = seed % 29;
        for (int y = 0; y < ch; y++)
          for (int x = 0; x < cw; x++)
            soft[y * cw + x] = 0.04f + 0.06f * Noise(x * SC * 0.7f + ox + 60, y * SC * 0.7f + oy + 70);

        // swallow the press, end on the release, so nothing underneath
        // gets clicked
        MouseUp += (s, e) => { if (e.Button == System.Windows.Forms.MouseButtons.Left) Blackout.End(); };
        KeyDown += (s, e) => { if (e.KeyCode == System.Windows.Forms.Keys.Escape) Blackout.End(); };
      }

      protected override System.Windows.Forms.CreateParams CreateParams {
        get {
          System.Windows.Forms.CreateParams cp = base.CreateParams;
          cp.ExStyle |= 0x80000 | 0x80 | 0x8; // layered, tool window (no Alt+Tab), topmost
          return cp;
        }
      }

      float Noise(float x, float y) {
        int ix = (int)Math.Floor(x), iy = (int)Math.Floor(y);
        float fx = x - ix, fy = y - iy;
        fx = fx * fx * (3 - 2 * fx);
        fy = fy * fy * (3 - 2 * fy);
        int x0 = ix & (TEX - 1), y0 = iy & (TEX - 1), x1 = (x0 + 1) & (TEX - 1), y1 = (y0 + 1) & (TEX - 1);
        float a = tex[y0 * TEX + x0], b = tex[y0 * TEX + x1], c = tex[y1 * TEX + x0], d = tex[y1 * TEX + x1];
        float top = a + (b - a) * fx, bot = c + (d - c) * fx;
        return top + (bot - top) * fy;
      }

      void EnsureSurface() {
        if (memDC != IntPtr.Zero) return;
        BitmapInfo bi = new BitmapInfo();
        bi.bmiHeader.biSize = 40;
        bi.bmiHeader.biWidth = W;
        bi.bmiHeader.biHeight = -H; // top-down rows
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        IntPtr screen = GetDC(IntPtr.Zero);
        memDC = CreateCompatibleDC(screen);
        ReleaseDC(IntPtr.Zero, screen);
        dib = CreateDIBSection(memDC, ref bi, 0, out bits, IntPtr.Zero, 0);
        oldBmp = SelectObject(memDC, dib);
        pixels = new int[W * H];
      }

      void FreeSurface() {
        if (memDC != IntPtr.Zero) {
          SelectObject(memDC, oldBmp);
          if (dib != IntPtr.Zero) DeleteObject(dib);
          DeleteDC(memDC);
        }
        memDC = dib = oldBmp = bits = IntPtr.Zero;
        pixels = null;
      }

      // in: smoke takes over; out: it drifts away (from wherever it got to)
      public void Play(bool goIn) {
        forward = goIn;
        fromP = p;
        toP = goIn ? P_MAX : P_MIN;
        double span = Math.Abs(toP - fromP) / (P_MAX - P_MIN);
        duration = Math.Max(0.15, (goIn ? IN_SECONDS : OUT_SECONDS) * span);
        if (!clock.IsRunning) clock.Start();
        startT = clock.Elapsed.TotalSeconds;
        finished = false;
        EnsureSurface();
        if (frame == null) {
          frame = new System.Windows.Forms.Timer();
          frame.Interval = 15;
          frame.Tick += (s, e) => Step();
        }
        frame.Start();
        Step();
      }

      void Step() {
        if (IsDisposed || finished) return;
        try {
          double t = clock.Elapsed.TotalSeconds;
          double k = Math.Min(1.0, (t - startT) / duration);
          // in: an even, steady creep; out: quick at first, then trailing off
          double e = forward ? k * k * (3 - 2 * k) : 1 - Math.Pow(1 - k, 3);
          p = fromP + (toP - fromP) * e;
          if (Plain) { k = 1.0; p = toP; }
          double r0 = clock.Elapsed.TotalMilliseconds;
          Render((float)t, (float)p);
          double took = clock.Elapsed.TotalMilliseconds - r0;
          frames++;
          renderMs += took;
          if (firstMs < 0) firstMs = took;
          if (took > slowestMs) slowestMs = took;
          if (k >= 1.0) {
            finished = true;
            frame.Stop();
            Pulse.Say("LOG:smoke " + (forward ? "in" : "out") + ": " + frames + " frames in " + (int)((t - startT) * 1000) + "ms, avg " + (int)(renderMs / Math.Max(1, frames)) + "ms/frame, first " + (int)firstMs + "ms, slowest " + (int)slowestMs + "ms, screen " + W + "x" + H);
            frames = 0; renderMs = 0; firstMs = -1; slowestMs = 0;
            if (forward) {
              // fully black now: nothing moves, nothing redraws
              pixels = null;
            } else {
              Blackout.Forget(this);
              Kill();
            }
          }
        } catch (Exception ex) {
          if (!reported) {
            reported = true;
            Pulse.Say("LOG:smoke frame failed: " + ex.GetType().Name + ": " + ex.Message + " @ " + Blackout.Where(ex));
          }
          // show plain black rather than nothing
          if (forward && !Plain) { Plain = true; }
        }
      }

      float Fbm(float x, float y) {
        return 0.62f * Noise(x, y) + 0.38f * Noise(x * 2.03f + 13.7f, y * 2.03f + 7.1f);
      }

      void Render(float t, float cover) {
        if (bits == IntPtr.Zero) return; // no drawing surface; never write blind
        if (pixels == null) pixels = new int[W * H];
        if (cover >= P_MAX - 0.001f) {
          // the end of rolling in: perfectly black, no leftover see-through bits
          for (int i = 0; i < pixels.Length; i++) pixels[i] = unchecked((int)0xFF000000);
        } else {
          // 1) density at each grid point: noise warped by noise that is itself
          //    warped, all drifting with time, so the smoke curls and rolls
          float fl = 0.22f;
          System.Threading.Tasks.Parallel.For(0, ch, cy => {
            for (int cx = 0; cx < cw; cx++) {
              int i = cy * cw + cx;
              float px = cx * SC + ox, py = cy * SC + oy;
              float qx = Fbm(px - t * fl * dirX, py - t * fl * dirY + t * 0.12f);
              float qy = Fbm(px + 5.2f - t * 0.09f, py + 1.3f - t * fl * dirY);
              float rx = Fbm(px + 3.6f * qx + 1.7f + t * 0.15f, py + 3.6f * qy + 9.2f);
              float ry = Fbm(px + 3.6f * qx + 8.3f, py + 3.6f * qy + 2.8f - t * 0.13f);
              float r = Fbm(px + 2.4f * rx, py + 2.4f * ry);
              // the front itself bends with the flow
              float u = (float)(cx * CELL) / W - 0.5f + 0.16f * (qx - 0.5f);
              float v = ((float)(cy * CELL) / H - 0.5f) * aspect + 0.16f * (qy - 0.5f);
              float d = (u * dirX + v * dirY + half) / (2 * half);
              float h = 0.70f * d + 0.30f * r;
              float sf = soft[i] + 0.03f * rx;
              float a = (cover - (h - sf)) / (2 * sf);
              if (a < 0) a = 0; else if (a > 1) a = 1;
              grid[i] = a * a * (3 - 2 * a);
            }
          });
          // 2) smooth (bilinear) blend between grid points, no hard blocks
          System.Threading.Tasks.Parallel.For(0, H, y => {
            int gy = y / CELL;
            float fy = (float)(y - gy * CELL) / CELL;
            int r0 = gy * cw, r1 = (gy + 1) * cw;
            int o = y * W;
            for (int gx = 0; gx * CELL < W; gx++) {
              float a0 = grid[r0 + gx] + (grid[r1 + gx] - grid[r0 + gx]) * fy;
              float a1 = grid[r0 + gx + 1] + (grid[r1 + gx + 1] - grid[r0 + gx + 1]) * fy;
              int x0 = gx * CELL, x1 = Math.Min(x0 + CELL, W);
              for (int x = x0; x < x1; x++) {
                float a = a0 + (a1 - a0) * (x - x0) / CELL;
                pixels[o + x] = ((int)(a * 255f + 0.5f)) << 24; // black, premultiplied
              }
            }
          });
        }
        Marshal.Copy(pixels, 0, bits, W * H);
        NativePoint dst = new NativePoint(); dst.X = Left; dst.Y = Top;
        NativePoint src = new NativePoint();
        NativeSize size = new NativeSize(); size.cx = W; size.cy = H;
        BlendFunc blend = new BlendFunc(); blend.BlendOp = 0; blend.BlendFlags = 0; blend.SourceConstantAlpha = 255; blend.AlphaFormat = 1;
        UpdateLayeredWindow(Handle, IntPtr.Zero, ref dst, ref size, memDC, ref src, 0, ref blend, 2);
      }

      // close right away
      public void Kill() {
        try {
          finished = true;
          if (frame != null) { frame.Stop(); frame.Dispose(); frame = null; }
          Close();
          FreeSurface();
          Dispose();
        } catch (Exception) { }
      }
    }
  }

  /* ---------- idle screen dimmer ----------
     Smoothly dims every monitor with a click-through overlay after X seconds
     of no mouse/keyboard input, with an optional smooth Gaussian blur of the
     screen behind it. Fades smoothly back out the instant the user moves the
     mouse, clicks, scrolls, or presses a key. */
  public static class Dimmer {
    [StructLayout(LayoutKind.Sequential)]
    struct LastInputInfo { public uint cbSize; public uint dwTime; }
    [StructLayout(LayoutKind.Sequential)]
    struct BmiHeader {
      public int biSize, biWidth, biHeight;
      public short biPlanes, biBitCount;
      public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Bmi { public BmiHeader bmiHeader; public int bmiColors; }

    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInputInfo plii);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h, uint affinity);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref Bmi bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr dst, int dx, int dy, int dw, int dh, IntPtr src, int sx, int sy, int sw, int sh, uint rop);

    const uint LWA_ALPHA = 0x2;
    const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
    const uint SRCCOPY = 0x00CC0020;
    const int HALFTONE = 4;
    const double FADE_IN_MS = 1200.0;
    const double FADE_OUT_MS = 320.0;

    enum Phase { Idle, FadingIn, Dimmed, FadingOut }

    static readonly List<DimForm> forms = new List<DimForm>();
    static readonly Stopwatch clock = Stopwatch.StartNew();
    static System.Windows.Forms.Timer watchTimer;
    static System.Windows.Forms.Timer animTimer;

    static bool enabled = false;
    static int afterSec = 120;
    static int cfgAmount = 60;
    static bool cfgBlur = false;
    static int cfgBlurAmount = 70;
    static bool skipFs = true;

    static Phase phase = Phase.Idle;
    static bool inPreview = false;
    static bool curBlur = false;
    static int curAmount = 60;
    static int curBlurAmount = 70;
    static bool allWdaOk = false;

    static double progress = 0.0;
    static double animFrom = 0.0;
    static double animTo = 0.0;
    static double animDur = FADE_IN_MS;
    static long animStartMs = 0;

    static uint startInputTick = 0;
    static long previewStartMs = 0;
    static bool previewArmed = false;
    static uint previewBaseTick = 0;
    static Point previewBasePos = Point.Empty;
    static long lastTopmostMs = 0;
    static long lastRefreshMs = 0;

    public static volatile bool Active = false;

    static uint GetLastInputTick() {
      LastInputInfo lii = new LastInputInfo();
      lii.cbSize = (uint)Marshal.SizeOf(typeof(LastInputInfo));
      return GetLastInputInfo(ref lii) ? lii.dwTime : unchecked((uint)Environment.TickCount);
    }

    static uint IdleMs() {
      return unchecked((uint)Environment.TickCount - GetLastInputTick());
    }

    static int Clamp(int v, int lo, int hi) {
      return v < lo ? lo : v > hi ? hi : v;
    }

    public static void Configure(bool on, int after, int amount, bool blur, int blurAmount, bool skipFullscreen) {
      int aSec = Clamp(after > 0 ? after : 120, 5, 3600);
      int amt = Clamp(amount > 0 ? amount : 60, 10, 95);
      int bAmt = Clamp(blurAmount > 0 ? blurAmount : 70, 10, 100);
      UiThread.Invoke(() => {
        enabled = on;
        afterSec = aSec;
        cfgAmount = amt;
        cfgBlur = blur;
        cfgBlurAmount = bAmt;
        skipFs = skipFullscreen;
        if (!enabled) {
          if (phase != Phase.Idle && !inPreview) StartFadeOut();
          else if (phase == Phase.Idle && watchTimer != null) watchTimer.Stop();
        } else {
          EnsureWatchTimer(phase == Phase.Idle ? 250 : 50);
        }
      });
    }

    public static void Preview(int amount, bool blur, int blurAmount) {
      int amt = Clamp(amount > 0 ? amount : cfgAmount, 10, 95);
      int bAmt = Clamp(blurAmount > 0 ? blurAmount : cfgBlurAmount, 10, 100);
      UiThread.Invoke(() => {
        if (Blackout.Active) return;
        StartDim(amt, blur, bAmt, true);
      });
    }

    public static void CancelNow() {
      UiThread.Invoke(() => {
        if (animTimer != null) animTimer.Stop();
        DestroyForms();
        phase = Phase.Idle;
        inPreview = false;
        progress = 0.0;
        Active = false;
        if (watchTimer != null) {
          if (enabled) watchTimer.Interval = 250;
          else watchTimer.Stop();
        }
      });
    }

    public static void Stop() {
      UiThread.Invoke(() => {
        if (watchTimer != null) { watchTimer.Stop(); watchTimer.Dispose(); watchTimer = null; }
        if (animTimer != null) { animTimer.Stop(); animTimer.Dispose(); animTimer = null; }
        DestroyForms();
        phase = Phase.Idle;
        inPreview = false;
        progress = 0.0;
        Active = false;
      });
    }

    static void EnsureWatchTimer(int intervalMs) {
      if (watchTimer == null) {
        watchTimer = new System.Windows.Forms.Timer();
        watchTimer.Tick += (s, e) => OnWatchTick();
      }
      if (watchTimer.Interval != intervalMs) watchTimer.Interval = intervalMs;
      if (!watchTimer.Enabled) watchTimer.Start();
    }

    static void EnsureAnimTimer() {
      if (animTimer == null) {
        animTimer = new System.Windows.Forms.Timer();
        animTimer.Interval = 15;
        animTimer.Tick += (s, e) => OnAnimTick();
      }
      if (!animTimer.Enabled) animTimer.Start();
    }

    static void DestroyForms() {
      foreach (DimForm f in forms.ToArray()) f.Kill();
      forms.Clear();
      allWdaOk = false;
    }

    static void StartDim(int amt, bool blur, int bAmt, bool preview) {
      DestroyForms();
      curAmount = amt;
      curBlur = blur;
      curBlurAmount = bAmt;
      inPreview = preview;
      progress = 0.0;
      startInputTick = GetLastInputTick();
      previewStartMs = clock.ElapsedMilliseconds;
      previewArmed = false;
      lastTopmostMs = clock.ElapsedMilliseconds;
      lastRefreshMs = clock.ElapsedMilliseconds;

      double dimFrac = curAmount / 100.0;
      bool wdaEvery = true;
      foreach (System.Windows.Forms.Screen sc in System.Windows.Forms.Screen.AllScreens) {
        try {
          DimForm df = new DimForm(sc.Bounds, curBlur);
          if (curBlur) df.CaptureAndBlur(dimFrac, curBlurAmount);
          forms.Add(df);
          df.Show();
          df.SetAlpha(0);
          if (curBlur) {
            if (!df.ExcludeFromCapture()) wdaEvery = false;
          }
        } catch (Exception ex) {
          Pulse.Say("LOG:dimmer form failed: " + ex.Message);
        }
      }
      allWdaOk = curBlur && wdaEvery && forms.Count > 0;
      if (forms.Count == 0) {
        phase = Phase.Idle;
        inPreview = false;
        Active = false;
        return;
      }

      Active = true;
      phase = Phase.FadingIn;
      animFrom = 0.0;
      animTo = 1.0;
      animDur = FADE_IN_MS;
      animStartMs = clock.ElapsedMilliseconds;
      EnsureWatchTimer(50);
      EnsureAnimTimer();
    }

    static void StartFadeOut() {
      if (phase == Phase.Idle || phase == Phase.FadingOut) return;
      phase = Phase.FadingOut;
      animFrom = progress;
      animTo = 0.0;
      animDur = Math.Max(80.0, FADE_OUT_MS * Math.Max(0.15, progress));
      animStartMs = clock.ElapsedMilliseconds;
      EnsureAnimTimer();
    }

    static void OnWatchTick() {
      try {
        if (Blackout.Active) {
          if (phase != Phase.Idle) CancelNow();
          return;
        }
        if (phase == Phase.Idle) {
          if (!enabled) {
            if (watchTimer != null) watchTimer.Stop();
            return;
          }
          if (IdleMs() >= (uint)afterSec * 1000u) {
            if (skipFs) {
              bool busy = false;
              try { busy = Game.Check() || Native.FullscreenInFront(); } catch (Exception) { }
              if (busy) return;
            }
            StartDim(cfgAmount, cfgBlur, cfgBlurAmount, false);
          }
          return;
        }
        if (phase == Phase.FadingIn || phase == Phase.Dimmed) {
          if (ShouldWake()) {
            StartFadeOut();
            return;
          }
          long now = clock.ElapsedMilliseconds;
          if (now - lastTopmostMs >= 1000) {
            lastTopmostMs = now;
            foreach (DimForm f in forms.ToArray()) {
              try { if (!f.IsDisposed) SetWindowPos(f.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); } catch (Exception) { }
            }
          }
          if (phase == Phase.Dimmed && curBlur && allWdaOk && now - lastRefreshMs >= 700) {
            lastRefreshMs = now;
            double dimFrac = curAmount / 100.0;
            foreach (DimForm f in forms.ToArray()) {
              try { if (!f.IsDisposed) f.CaptureAndBlur(dimFrac, curBlurAmount); } catch (Exception) { }
            }
          }
        }
      } catch (Exception) { }
    }

    static bool ShouldWake() {
      if (!inPreview) return GetLastInputTick() != startInputTick;
      if (clock.ElapsedMilliseconds - previewStartMs < 450) return false;
      if (!previewArmed) {
        previewBaseTick = GetLastInputTick();
        previewBasePos = System.Windows.Forms.Cursor.Position;
        previewArmed = true;
        return false;
      }
      uint tick = GetLastInputTick();
      if (tick == previewBaseTick) return false;
      Point pos = System.Windows.Forms.Cursor.Position;
      int dx = Math.Abs(pos.X - previewBasePos.X);
      int dy = Math.Abs(pos.Y - previewBasePos.Y);
      if ((dx == 0 && dy == 0) || dx >= 6 || dy >= 6) return true;
      // tiny 1-5 px optical sensor drift: keep preview steady
      previewBaseTick = tick;
      return false;
    }

    static void OnAnimTick() {
      try {
        if ((phase == Phase.FadingIn) && ShouldWake()) {
          StartFadeOut();
        }
        double elapsed = clock.ElapsedMilliseconds - animStartMs;
        double k = animDur <= 0 ? 1.0 : Math.Min(1.0, Math.Max(0.0, elapsed / animDur));
        double e = 1.0 - Math.Pow(1.0 - k, 3.0);
        progress = animFrom + (animTo - animFrom) * e;
        ApplyAlpha();

        if (k >= 1.0) {
          if (animTimer != null) animTimer.Stop();
          if (phase == Phase.FadingIn) {
            progress = 1.0;
            ApplyAlpha();
            phase = Phase.Dimmed;
            lastRefreshMs = clock.ElapsedMilliseconds;
          } else if (phase == Phase.FadingOut) {
            DestroyForms();
            phase = Phase.Idle;
            inPreview = false;
            progress = 0.0;
            Active = false;
            if (watchTimer != null) {
              if (enabled) watchTimer.Interval = 250;
              else watchTimer.Stop();
            }
          }
        }
      } catch (Exception) { }
    }

    static void ApplyAlpha() {
      double target = curBlur ? progress : progress * (curAmount / 100.0);
      byte a = (byte)Clamp((int)Math.Round(target * 255.0), 0, 255);
      foreach (DimForm f in forms.ToArray()) {
        try { if (!f.IsDisposed) f.SetAlpha(a); } catch (Exception) { }
      }
    }

    // 3-pass separable sliding-window box blur (converges to Gaussian blur)
    static void BlurPixels(int[] src, int[] tmp, int w, int h, int r, double keep) {
      if (r > 0 && w > 2 && h > 2) {
        int rad = Math.Min(r, Math.Max(1, Math.Min(w, h) / 2 - 1));
        for (int pass = 0; pass < 3; pass++) {
          BoxBlurH(src, tmp, w, h, rad);
          BoxBlurV(tmp, src, w, h, rad);
        }
      }
      int mul = Clamp((int)Math.Round(keep * 256.0), 0, 256);
      if (mul < 256) {
        for (int i = 0; i < src.Length; i++) {
          int px = src[i];
          int rr = (((px >> 16) & 0xFF) * mul) >> 8;
          int gg = (((px >> 8) & 0xFF) * mul) >> 8;
          int bb = ((px & 0xFF) * mul) >> 8;
          src[i] = unchecked((int)0xFF000000) | (rr << 16) | (gg << 8) | bb;
        }
      }
    }

    static void BoxBlurH(int[] src, int[] dst, int w, int h, int r) {
      int span = r + r + 1;
      for (int y = 0; y < h; y++) {
        int row = y * w;
        int first = src[row];
        int last = src[row + w - 1];
        int sr = ((first >> 16) & 0xFF) * (r + 1);
        int sg = ((first >> 8) & 0xFF) * (r + 1);
        int sb = (first & 0xFF) * (r + 1);
        for (int j = 1; j <= r; j++) {
          int p = src[row + (j < w ? j : w - 1)];
          sr += (p >> 16) & 0xFF;
          sg += (p >> 8) & 0xFF;
          sb += p & 0xFF;
        }
        for (int x = 0; x < w; x++) {
          dst[row + x] = unchecked((int)0xFF000000) | ((sr / span) << 16) | ((sg / span) << 8) | (sb / span);
          int addIdx = x + r + 1;
          int subIdx = x - r;
          int pAdd = addIdx < w ? src[row + addIdx] : last;
          int pSub = subIdx >= 0 ? src[row + subIdx] : first;
          sr += ((pAdd >> 16) & 0xFF) - ((pSub >> 16) & 0xFF);
          sg += ((pAdd >> 8) & 0xFF) - ((pSub >> 8) & 0xFF);
          sb += (pAdd & 0xFF) - (pSub & 0xFF);
        }
      }
    }

    static void BoxBlurV(int[] src, int[] dst, int w, int h, int r) {
      int span = r + r + 1;
      for (int x = 0; x < w; x++) {
        int first = src[x];
        int last = src[(h - 1) * w + x];
        int sr = ((first >> 16) & 0xFF) * (r + 1);
        int sg = ((first >> 8) & 0xFF) * (r + 1);
        int sb = (first & 0xFF) * (r + 1);
        for (int j = 1; j <= r; j++) {
          int p = src[(j < h ? j : h - 1) * w + x];
          sr += (p >> 16) & 0xFF;
          sg += (p >> 8) & 0xFF;
          sb += p & 0xFF;
        }
        for (int y = 0; y < h; y++) {
          dst[y * w + x] = unchecked((int)0xFF000000) | ((sr / span) << 16) | ((sg / span) << 8) | (sb / span);
          int addIdx = y + r + 1;
          int subIdx = y - r;
          int pAdd = addIdx < h ? src[addIdx * w + x] : last;
          int pSub = subIdx >= 0 ? src[subIdx * w + x] : first;
          sr += ((pAdd >> 16) & 0xFF) - ((pSub >> 16) & 0xFF);
          sg += ((pAdd >> 8) & 0xFF) - ((pSub >> 8) & 0xFF);
          sb += (pAdd & 0xFF) - (pSub & 0xFF);
        }
      }
    }

    class DimForm : System.Windows.Forms.Form {
      readonly Rectangle mon;
      readonly bool useBlur;
      Bitmap bmp;
      int[] pxA;
      int[] pxB;
      int lastAlpha = -1;

      public DimForm(Rectangle bounds, bool blur) {
        mon = bounds;
        useBlur = blur;
        FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = System.Windows.Forms.FormStartPosition.Manual;
        Bounds = bounds;
        BackColor = Color.Black;
        DoubleBuffered = true;
      }

      protected override bool ShowWithoutActivation { get { return true; } }

      protected override System.Windows.Forms.CreateParams CreateParams {
        get {
          System.Windows.Forms.CreateParams cp = base.CreateParams;
          // tool window, never activates, click-through, layered, topmost
          cp.ExStyle |= 0x80 | 0x08000000 | 0x20 | 0x80000 | 0x8;
          return cp;
        }
      }

      protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        SetLayeredWindowAttributes(Handle, 0, 0, LWA_ALPHA);
        lastAlpha = 0;
      }

      protected override void WndProc(ref System.Windows.Forms.Message m) {
        if (m.Msg == 0x84) { // WM_NCHITTEST
          m.Result = new IntPtr(-1); // HTTRANSPARENT
          return;
        }
        base.WndProc(ref m);
      }

      public bool ExcludeFromCapture() {
        try { return SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE); } catch (Exception) { return false; }
      }

      public void SetAlpha(byte a) {
        if (a == lastAlpha || IsDisposed) return;
        lastAlpha = a;
        SetLayeredWindowAttributes(Handle, 0, a, LWA_ALPHA);
      }

      public void CaptureAndBlur(double dimFrac, int blurPct) {
        int div = blurPct <= 30 ? 2 : 4;
        int bw = Math.Max(16, mon.Width / div);
        int bh = Math.Max(16, mon.Height / div);
        int rad = blurPct <= 30
          ? Math.Max(1, (int)Math.Round(1.0 + ((blurPct - 10.0) / 20.0) * 4.0))
          : Math.Max(3, (int)Math.Round(3.0 + ((blurPct - 30.0) / 70.0) * 14.0));

        IntPtr screenDC = IntPtr.Zero, memDC = IntPtr.Zero, dib = IntPtr.Zero, oldBmp = IntPtr.Zero, bits = IntPtr.Zero;
        try {
          screenDC = GetDC(IntPtr.Zero);
          memDC = CreateCompatibleDC(screenDC);
          Bmi bi = new Bmi();
          bi.bmiHeader.biSize = 40;
          bi.bmiHeader.biWidth = bw;
          bi.bmiHeader.biHeight = -bh;
          bi.bmiHeader.biPlanes = 1;
          bi.bmiHeader.biBitCount = 32;
          dib = CreateDIBSection(memDC, ref bi, 0, out bits, IntPtr.Zero, 0);
          if (dib == IntPtr.Zero || bits == IntPtr.Zero) return;
          oldBmp = SelectObject(memDC, dib);
          SetStretchBltMode(memDC, HALFTONE);
          StretchBlt(memDC, 0, 0, bw, bh, screenDC, mon.X, mon.Y, mon.Width, mon.Height, SRCCOPY);

          int count = bw * bh;
          if (pxA == null || pxA.Length != count) { pxA = new int[count]; pxB = new int[count]; }
          Marshal.Copy(bits, pxA, 0, count);
        } finally {
          if (memDC != IntPtr.Zero && oldBmp != IntPtr.Zero) SelectObject(memDC, oldBmp);
          if (dib != IntPtr.Zero) DeleteObject(dib);
          if (memDC != IntPtr.Zero) DeleteDC(memDC);
          if (screenDC != IntPtr.Zero) ReleaseDC(IntPtr.Zero, screenDC);
        }

        BlurPixels(pxA, pxB, bw, bh, rad, 1.0 - dimFrac);

        Bitmap next = new Bitmap(bw, bh, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
        System.Drawing.Imaging.BitmapData bd = next.LockBits(
          new Rectangle(0, 0, bw, bh),
          System.Drawing.Imaging.ImageLockMode.WriteOnly,
          System.Drawing.Imaging.PixelFormat.Format32bppRgb
        );
        try {
          Marshal.Copy(pxA, 0, bd.Scan0, bw * bh);
        } finally {
          next.UnlockBits(bd);
        }
        Bitmap prev = bmp;
        bmp = next;
        if (prev != null) prev.Dispose();
        if (IsHandleCreated) Invalidate();
      }

      protected override void OnPaint(System.Windows.Forms.PaintEventArgs e) {
        if (useBlur && bmp != null) {
          e.Graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
          e.Graphics.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;
          using (System.Drawing.Imaging.ImageAttributes ia = new System.Drawing.Imaging.ImageAttributes()) {
            ia.SetWrapMode(System.Drawing.Drawing2D.WrapMode.TileFlipXY);
            e.Graphics.DrawImage(bmp, ClientRectangle, 0, 0, bmp.Width, bmp.Height, GraphicsUnit.Pixel, ia);
          }
          return;
        }
        base.OnPaint(e);
      }

      public void Kill() {
        try {
          if (bmp != null) { bmp.Dispose(); bmp = null; }
          pxA = null;
          pxB = null;
          Close();
          Dispose();
        } catch (Exception) { }
      }
    }
  }

  /* ---------- Bluetooth audio: connect / disconnect ----------
     The same request Windows Settings sends: every Bluetooth audio
     endpoint sits on a Bluetooth audio driver that takes a one-shot
     "reconnect" or "disconnect" property. */
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class BtEnumCom { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IBtEnum {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IBtColl devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IBtDev device);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IBtDev device);
  }

  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IBtColl {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int Item(int index, out IBtDev device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IBtDev {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    [PreserveSig] int OpenPropertyStore(int access, out IBtProps props);
  }

  [StructLayout(LayoutKind.Sequential)]
  struct BtPropKey { public Guid fmtid; public int pid; }

  [StructLayout(LayoutKind.Explicit)]
  struct BtPropVar {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr p;
    [FieldOffset(16)] public IntPtr p2;
  }

  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IBtProps {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetAt(int index, out BtPropKey key);
    [PreserveSig] int GetValue(ref BtPropKey key, out BtPropVar value);
  }

  [ComImport, Guid("2A07407E-6497-4A18-9787-32F79BD0D98F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IBtTopo {
    [PreserveSig] int GetConnectorCount(out int count);
    [PreserveSig] int GetConnector(int index, out IBtConn connector);
    [PreserveSig] int GetSubunitCount(out int count);
    [PreserveSig] int GetSubunit(int index, out IntPtr subunit);
    [PreserveSig] int GetPartById(int id, out IntPtr part);
    [PreserveSig] int GetDeviceId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  }

  [ComImport, Guid("9c2c4058-23f5-41de-877a-df3af236a09e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IBtConn {
    [PreserveSig] int GetConnType(out int type);
    [PreserveSig] int GetDataFlow(out int flow);
    [PreserveSig] int ConnectTo(IntPtr other);
    [PreserveSig] int Disconnect();
    [PreserveSig] int IsConnected(out int connected);
    [PreserveSig] int GetConnectedTo(out IBtConn other);
  }

  [ComImport, Guid("AE2DE0E4-5BCA-4F2D-AA46-5D13F8FDB3A9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IBtPart {
    [PreserveSig] int GetName(out IntPtr name);
    [PreserveSig] int GetLocalId(out int id);
    [PreserveSig] int GetGlobalId(out IntPtr id);
    [PreserveSig] int GetPartType(out int type);
    [PreserveSig] int GetSubType(out Guid sub);
    [PreserveSig] int GetControlInterfaceCount(out int count);
    [PreserveSig] int GetControlInterface(int index, out IntPtr iface);
    [PreserveSig] int EnumPartsIncoming(out IntPtr parts);
    [PreserveSig] int EnumPartsOutgoing(out IntPtr parts);
    [PreserveSig] int GetTopologyObject(out IBtTopo topology);
    [PreserveSig] int Activate(int clsCtx, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }

  [StructLayout(LayoutKind.Sequential)]
  struct KsPropertyReq { public Guid Set; public int Id; public int Flags; }

  [ComImport, Guid("28F54685-06FD-11D2-B27A-00A0C9223196"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IBtKs {
    [PreserveSig] int KsProperty(ref KsPropertyReq property, int propertyLength, IntPtr data, int dataLength, out int returned);
  }

  public static class BtAudio {
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref BtPropVar v);
    static readonly Guid BtAudioSet = new Guid("7FA06C40-B8F6-4C7E-8556-E8C33A12E54D");

    static string Prop(IBtDev dev, Guid fmt, int pid) {
      try {
        IBtProps ps;
        if (dev.OpenPropertyStore(0, out ps) != 0 || ps == null) return "";
        BtPropKey k = new BtPropKey(); k.fmtid = fmt; k.pid = pid;
        BtPropVar v;
        if (ps.GetValue(ref k, out v) != 0) return "";
        string s = v.vt == 31 && v.p != IntPtr.Zero ? Marshal.PtrToStringUni(v.p) : "";
        PropVariantClear(ref v);
        return s ?? "";
      } catch (Exception) { return ""; }
    }

    static bool NameMatches(IBtDev dev, string name) {
      if (name.Length == 0) return false;
      // the Bluetooth device's own name ("WH-1000XM4", "WH-1000XM4 Hands-Free")
      string iface = Prop(dev, new Guid("026e516e-b814-414b-83cd-856d6fef4822"), 2);
      if (iface.Length > 0 && iface.StartsWith(name, StringComparison.OrdinalIgnoreCase)) return true;
      // the endpoint's name ("Headphones (WH-1000XM4)")
      string full = Prop(dev, new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), 14);
      return full.IndexOf("(" + name, StringComparison.OrdinalIgnoreCase) >= 0;
    }

    // what the last attempt found, for debug.log
    public static string LastLog = "";

    [StructLayout(LayoutKind.Sequential)]
    struct SpIfaceData { public int cbSize; public Guid cls; public int flags; public IntPtr reserved; }
    [DllImport("setupapi.dll", SetLastError = true)]
    static extern IntPtr SetupDiGetClassDevs(ref Guid cls, IntPtr enumerator, IntPtr hwnd, int flags);
    [DllImport("setupapi.dll", SetLastError = true)]
    static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr devInfo, ref Guid cls, int index, ref SpIfaceData data);
    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref SpIfaceData data, IntPtr detail, int size, out int required, IntPtr devInfo);
    [DllImport("setupapi.dll")]
    static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sec, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(IntPtr h, uint code, byte[] inBuf, int inLen, IntPtr outBuf, int outLen, ref int returned, IntPtr overlapped);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr h);

    // every audio driver interface Windows has for this Bluetooth address
    static List<string> AudioInterfaces(string mac) {
      List<string> list = new List<string>();
      Guid cat = new Guid("6994AD04-93EF-11D0-A3CC-00A0C9223196"); // KSCATEGORY_AUDIO
      IntPtr set = SetupDiGetClassDevs(ref cat, IntPtr.Zero, IntPtr.Zero, 0x12); // present | interfaces
      if (set == IntPtr.Zero || set == new IntPtr(-1)) return list;
      try {
        for (int i = 0; i < 512; i++) {
          SpIfaceData d = new SpIfaceData();
          d.cbSize = Marshal.SizeOf(typeof(SpIfaceData));
          if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref cat, i, ref d)) break;
          int need;
          SetupDiGetDeviceInterfaceDetail(set, ref d, IntPtr.Zero, 0, out need, IntPtr.Zero);
          if (need <= 0) continue;
          IntPtr buf = Marshal.AllocHGlobal(need);
          try {
            Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
            int dummy;
            if (!SetupDiGetDeviceInterfaceDetail(set, ref d, buf, need, out dummy, IntPtr.Zero)) continue;
            string path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
            string low = (path ?? "").ToLowerInvariant();
            if (low.IndexOf("bth") >= 0 && low.IndexOf(mac) >= 0) list.Add(path);
          } finally { Marshal.FreeHGlobal(buf); }
        }
      } finally { SetupDiDestroyDeviceInfoList(set); }
      return list;
    }

    // Sends the one-shot straight to a driver interface: through the audio
    // system first, then as a plain driver request.
    static int PokePath(IBtEnum en, string path, bool connect, StringBuilder log) {
      try {
        IBtDev ksDev;
        int ghr = en.GetDevice("{2}." + path, out ksDev);
        if (ghr == 0 && ksDev != null) {
          Guid ksIid = typeof(IBtKs).GUID;
          object ko;
          int ahr = ksDev.Activate(ref ksIid, 0x17, IntPtr.Zero, out ko);
          if (ahr == 0 && ko != null) {
            int hr = Poke((IBtKs)ko, connect);
            log.Append(" mm-hr=").Append(hr.ToString("x"));
            if (hr >= 0) return hr;
          } else log.Append(" mm-activate=").Append(ahr.ToString("x"));
        } else log.Append(" mm-get=").Append(ghr.ToString("x"));
      } catch (Exception e) { log.Append(" mm-err=").Append(e.Message); }
      try {
        IntPtr h = CreateFile(path, 0xC0000000, 3, IntPtr.Zero, 3, 0x80, IntPtr.Zero);
        if (h == IntPtr.Zero || h == new IntPtr(-1)) {
          log.Append(" open-err=").Append(Marshal.GetLastWin32Error());
          return -1;
        }
        try {
          byte[] req = new byte[24];
          BtAudioSet.ToByteArray().CopyTo(req, 0);
          BitConverter.GetBytes(connect ? 0 : 1).CopyTo(req, 16);
          BitConverter.GetBytes(1).CopyTo(req, 20); // KSPROPERTY_TYPE_GET
          int got = 0;
          bool ok = DeviceIoControl(h, 0x002F0003, req, 24, IntPtr.Zero, 0, ref got, IntPtr.Zero); // IOCTL_KS_PROPERTY
          int err = ok ? 0 : Marshal.GetLastWin32Error();
          log.Append(" ioctl=").Append(ok ? "ok" : err.ToString());
          // "more data" / "set not found" style answers still mean the request arrived
          return ok || err == 234 ? 0 : -1;
        } finally { CloseHandle(h); }
      } catch (Exception e) { log.Append(" ioctl-err=").Append(e.Message); return -1; }
    }

    static int Poke(IBtKs ks, bool connect) {
      KsPropertyReq req = new KsPropertyReq();
      req.Set = BtAudioSet;
      req.Id = connect ? 0 : 1; // one-shot reconnect / disconnect
      req.Flags = 1; // KSPROPERTY_TYPE_GET
      int got;
      return ks.KsProperty(ref req, Marshal.SizeOf(typeof(KsPropertyReq)), IntPtr.Zero, 0, out got);
    }

    /* Returns how many Bluetooth audio drivers took the request
       (0 = nothing matched or nothing accepted it). */
    public static int Send(string name, string mac, bool connect) {
      int done = 0;
      string want = (mac ?? "").Replace(":", "").Replace("-", "").ToLowerInvariant();
      string nm = (name ?? "").Trim();
      HashSet<string> seen = new HashSet<string>();
      StringBuilder log = new StringBuilder();
      IBtEnum en;
      try { en = (IBtEnum)new BtEnumCom(); } catch (Exception e) { LastLog = "no enumerator: " + e.Message; return 0; }

      // First: the device's own Bluetooth audio driver, found by its address.
      // (With Intel's Bluetooth audio offload, a connected device's speaker
      // entry points at the Intel sound chip instead, so this is the only
      // way to reach it for "disconnect".)
      if (want.Length == 12) {
        try {
          HashSet<string> nodes = new HashSet<string>();
          foreach (string path in AudioInterfaces(want)) {
            string node = path.ToLowerInvariant();
            int cut = node.LastIndexOf("#{");
            if (cut > 0) node = node.Substring(0, cut);
            if (nodes.Contains(node)) continue;
            string shortPath = path.Length > 90 ? path.Substring(0, 90) : path;
            log.Append(" {").Append(shortPath);
            int hr = PokePath(en, path, connect, log);
            log.Append("}");
            if (hr >= 0) { nodes.Add(node); done++; }
          }
        } catch (Exception e) { log.Append(" iface-err=").Append(e.Message); }
        if (done > 0) {
          LastLog = "want '" + nm + "' " + want + (connect ? " connect" : " disconnect") + " (direct) ->" + log.ToString();
          return done;
        }
      }
      for (int flow = 0; flow < 2; flow++) {
        IBtColl coll;
        if (en.EnumAudioEndpoints(flow, 0xF, out coll) != 0 || coll == null) continue;
        int n;
        if (coll.GetCount(out n) != 0) continue;
        for (int i = 0; i < n; i++) {
          string step = "item";
          try {
            IBtDev dev;
            if (coll.Item(i, out dev) != 0 || dev == null) continue;
            string label = Prop(dev, new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), 14);
            bool nameMatch = NameMatches(dev, nm);
            log.Append(" [").Append(label);
            step = "topology";
            Guid topoId = typeof(IBtTopo).GUID;
            object o;
            int thr = dev.Activate(ref topoId, 0x17, IntPtr.Zero, out o);
            if (thr != 0 || o == null) { log.Append(" topo=").Append(thr.ToString("x")).Append("]"); continue; }
            IBtTopo topo = (IBtTopo)o;
            IBtConn c, other;
            step = "connector";
            if (topo.GetConnector(0, out c) != 0 || c == null) { log.Append(" no-connector]"); continue; }
            step = "connected-to";
            int chr = c.GetConnectedTo(out other);
            if (chr != 0 || other == null) { log.Append(" not-connected=").Append(chr.ToString("x")).Append("]"); continue; }
            step = "part";
            IBtPart part = (IBtPart)other;
            IBtTopo ksTopo;
            if (part.GetTopologyObject(out ksTopo) != 0 || ksTopo == null) { log.Append(" no-ks-topology]"); continue; }
            string ksId;
            if (ksTopo.GetDeviceId(out ksId) != 0 || ksId == null) { log.Append(" no-ks-id]"); continue; }
            string low = ksId.ToLowerInvariant();
            log.Append(" ").Append(low.Length > 90 ? low.Substring(0, 90) : low);
            bool match = (want.Length == 12 && low.IndexOf(want) >= 0) || nameMatch;
            if (!match) { log.Append("]"); continue; }
            log.Append(" MATCH");
            if (!seen.Add(low)) { log.Append(" dup]"); continue; }
            int hr = -1;
            step = "ks-device";
            // usual route: open the Bluetooth audio driver as a device and
            // ask it directly
            try {
              IBtDev ksDev;
              int ghr = en.GetDevice(ksId, out ksDev);
              if (ghr == 0 && ksDev != null) {
                Guid ksIid = typeof(IBtKs).GUID;
                object ko;
                int ahr = ksDev.Activate(ref ksIid, 0x17, IntPtr.Zero, out ko);
                if (ahr == 0 && ko != null) hr = Poke((IBtKs)ko, connect);
                else log.Append(" dev-activate=").Append(ahr.ToString("x"));
              } else log.Append(" no-ksdev=").Append(ghr.ToString("x"));
            } catch (Exception e) { log.Append(" dev-err=").Append(e.Message); }
            // backup route: through the topology part
            if (hr < 0) {
              step = "ks-part";
              try {
                Guid ksIid = typeof(IBtKs).GUID;
                object ko;
                int ahr = part.Activate(0x17, ref ksIid, out ko);
                if (ahr == 0 && ko != null) hr = Poke((IBtKs)ko, connect);
                else log.Append(" part-activate=").Append(ahr.ToString("x"));
              } catch (Exception e) { log.Append(" part-err=").Append(e.Message); }
            }
            log.Append(" hr=").Append(hr.ToString("x")).Append("]");
            if (hr >= 0) done++;
          } catch (Exception e) { log.Append(" err@").Append(step).Append("=").Append(e.Message).Append("]"); }
        }
      }
      LastLog = "want '" + nm + "' " + want + (connect ? " connect" : " disconnect") + " ->" + log.ToString();
      return done;
    }
  }

  /* ---------- airplane mode ----------
     Windows' own airplane-mode switch (the one in Quick Settings). */
  [ComImport, Guid("581333F6-28DB-41BE-BC7A-FF201F12F3F6")]
  class RadioManagerCom { }

  [ComImport, Guid("DB3AFBFB-08E6-46C6-AA70-BF9A34C30AB7"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IRadioManager {
    [PreserveSig] int IsRMSupported(out int supported);
    [PreserveSig] int GetUIRadioInstances([MarshalAs(UnmanagedType.IUnknown)] out object list);
    [PreserveSig] int GetSystemRadioState(out int enabled, out int unused, out int reason);
    [PreserveSig] int SetSystemRadioState(int enabled);
  }

  public static class Airplane {
    static IRadioManager mgr;
    static IRadioManager Mgr() {
      if (mgr == null) mgr = (IRadioManager)new RadioManagerCom();
      return mgr;
    }
    // 1 = airplane mode on, 0 = off, -1 = can't tell
    public static int Get() {
      try {
        int enabled, a, b;
        if (Mgr().GetSystemRadioState(out enabled, out a, out b) == 0) return enabled == 0 ? 1 : 0;
      } catch (Exception) { mgr = null; }
      return -1;
    }
    public static bool Set(bool on) {
      try { return Mgr().SetSystemRadioState(on ? 0 : 1) == 0; } catch (Exception) { mgr = null; return false; }
    }
  }

  /* ---------- Free Download Manager's downloads (top bar) ----------
     FDM has no way for other programs to ask how its downloads are doing
     (its add-ons can only turn web pages into download links, and new
     downloads only reach its database once they're done). But it keeps a
     detailed log while it runs, and that log is followed here as it's
     written:
       - each download's name and full size, and how far each of its pieces
         had got whenever one starts, stops or finishes;
       - when it starts, finishes, is paused ("stopping" on its own), is
         removed ("removing N downloads", then it stops), or stops by itself
         (failed).
     Between log lines, the bytes FDM writes to disk (Windows counts them per
     program) fill in how far it's got, so the progress moves smoothly.
     Only reading: nothing in FDM is changed. */
  public static class Fdm {
    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters { public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; }
    [DllImport("kernel32.dll")] static extern bool GetProcessIoCounters(IntPtr h, out IoCounters c);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_open_v2")] static extern int DbOpen(byte[] path, out IntPtr db, int flags, IntPtr vfs);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_close")] static extern int DbClose(IntPtr db);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_busy_timeout")] static extern int DbBusy(IntPtr db, int ms);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_prepare_v2")] static extern int DbPrepare(IntPtr db, byte[] sql, int n, out IntPtr stmt, IntPtr tail);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_step")] static extern int DbStep(IntPtr stmt);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_finalize")] static extern int DbFinalize(IntPtr stmt);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_text16")] static extern IntPtr DbText16(IntPtr stmt, int i);
    [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_int64")] static extern long DbInt64(IntPtr stmt, int i);

    class Dl {
      public long Id;
      public string Name = "";
      public long Total;
      public string State = "starting"; // downloading | paused | failed | done | canceled
      public DateTime ChangedAt = DateTime.MinValue; // (log time)
      public bool Building, UserStop, Running;
      public readonly Dictionary<int, long> SecDone = new Dictionary<int, long>();
      public long Logged { get { long s = 0; foreach (long v in SecDone.Values) s += v; return s; } }
      public double Est, LastEst = -1, Speed;
      public bool Announced;
      public bool InDb; // FDM has saved it to its database (seen there)
    }

    static readonly object gate = new object();
    static readonly Dictionary<long, Dl> dls = new Dictionary<long, Dl>();
    static int pid = 0;
    static string logPath = null, exePath = null;
    static long logPos = 0;
    static string partial = "";
    static long procCheckAt = -100000, lastAt = 0;
    static ulong lastWritten = 0;
    static bool haveWritten = false;
    static string lastProblem = "";
    // "removing N downloads": the next N downloads to stop are being removed
    static int removeLeft = 0;
    static DateTime removeAt = DateTime.MinValue;
    static DateTime lineAt = DateTime.MinValue;
    // downloads hidden from the bar by hand (until they start again)
    static readonly HashSet<long> hidden = new HashSet<long>();
    // looking in FDM's database: which stopped downloads are still there
    static long dbCheckAt = 0;
    static int removalToCheck = 0;
    static long removalCheckAt = 0;

    static readonly Regex lineRe = new Regex(@"^\[([0-9T:\.\-]+)\]\[t:\d+\] \[(\w+)(?: #(\d+))?\]:? (.*)$", RegexOptions.Compiled);
    static readonly Regex secRe = new Regex(@"^section #(\d+) (started|stopped|finished) \(offset: (-?\d+), size: (-?\d+), done: (-?\d+)\)", RegexOptions.Compiled);
    static readonly Regex createRe = new Regex(@"^creating section: #(\d+)\(offset:(-?\d+), size:(-?\d+)\)", RegexOptions.Compiled);
    static readonly Regex removeRe = new Regex(@"^removing (\d+) downloads", RegexOptions.Compiled);

    static long Now() { return Environment.TickCount & 0x7fffffffL; }
    static void Problem(string s) { if (s != lastProblem) { lastProblem = s; Pulse.Say("LOG:FDM downloads: " + s); } }
    static string Label(Dl d) { return d.Name.Length > 0 ? d.Name : "download #" + d.Id; }

    static string DataDir() {
      return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Softdeluxe\\Free Download Manager");
    }

    // the log of the FDM that's running now: its file name ends in "_pid<id>_..."
    static string FindLog(int id) {
      try {
        string dir = Path.Combine(DataDir(), "logs");
        if (!Directory.Exists(dir)) return null;
        string best = null;
        DateTime bestAt = DateTime.MinValue;
        foreach (string f in Directory.GetFiles(dir, "FDM_*_pid" + id + "_*.txt", SearchOption.AllDirectories)) {
          DateTime at = File.GetLastWriteTimeUtc(f);
          if (best == null || at > bestAt) { best = f; bestAt = at; }
        }
        return best;
      } catch (Exception) { return null; }
    }

    static string NameFromDisposition(string v) {
      Match m = Regex.Match(v, @"filename\*\s*=\s*[A-Za-z0-9\-]+''([^;]+)", RegexOptions.IgnoreCase);
      if (m.Success) { try { return Uri.UnescapeDataString(m.Groups[1].Value.Trim()); } catch (Exception) { } }
      m = Regex.Match(v, "filename\\s*=\\s*\"([^\"]+)\"", RegexOptions.IgnoreCase);
      if (m.Success) return m.Groups[1].Value.Trim();
      m = Regex.Match(v, @"filename\s*=\s*([^;]+)", RegexOptions.IgnoreCase);
      return m.Success ? m.Groups[1].Value.Trim() : null;
    }

    static void SetState(Dl d, string st) {
      if (d.State == st) return;
      d.State = st;
      d.ChangedAt = lineAt;
      if (d.Announced || st == "downloading") Pulse.Say("LOG:FDM download " + st + ": " + Label(d));
      d.Announced = true;
    }

    // removed downloads that weren't running (they don't stop, so they can't
    // be told apart): only when it's clear which ones they were
    static void SettleRemoval() {
      if (removeLeft <= 0 || (lineAt - removeAt).TotalSeconds < 1.5) return;
      // (the removed ones that were going have been counted off already:
      // these are the ones that weren't)
      List<Dl> idle = Idle();
      // (dated when FDM removed them, so after a restart old removals don't
      // play again on the bar)
      if (idle.Count == removeLeft) foreach (Dl d in idle) { SetState(d, "canceled"); d.ChangedAt = removeAt; }
      else if (idle.Count > 0) {
        // which ones: FDM's database is asked in a moment (it drops a removed
        // download from there, if it had saved it)
        removalToCheck = removeLeft;
        removalCheckAt = Now() + 1500;
      }
      removeLeft = 0;
    }
    /* The downloads that aren't going: paused, failed, or added but never
       started (waiting their turn in FDM). Removing one of these doesn't
       show up in the log as it stopping. */
    static List<Dl> Idle() {
      List<Dl> idle = new List<Dl>();
      foreach (Dl d in dls.Values)
        if (d.State == "paused" || d.State == "failed" || (d.State == "starting" && !d.Building && !d.Running)) idle.Add(d);
      return idle;
    }

    /* Which of these downloads FDM's database still has (null: couldn't look). */
    static HashSet<long> InDatabase(List<Dl> list) {
      if (list.Count == 0) return new HashSet<long>();
      StringBuilder ids = new StringBuilder();
      foreach (Dl d in list) { if (ids.Length > 0) ids.Append(','); ids.Append(d.Id); }
      HashSet<long> found = new HashSet<long>();
      IntPtr db;
      try {
        if (DbOpen(Encoding.UTF8.GetBytes(Path.Combine(DataDir(), "db.sqlite") + "\0"), out db, 1, IntPtr.Zero) != 0) { if (db != IntPtr.Zero) DbClose(db); return null; }
      } catch (Exception) { return null; }
      try {
        DbBusy(db, 300);
        IntPtr st;
        if (DbPrepare(db, Encoding.UTF8.GetBytes("SELECT id FROM downloads WHERE id IN (" + ids + ")\0"), -1, out st, IntPtr.Zero) != 0) return null;
        try {
          int rc;
          while ((rc = DbStep(st)) == 100) found.Add(DbInt64(st, 0));
          if (rc != 101) return null; // (not SQLITE_DONE: busy or broken)
        } finally { DbFinalize(st); }
      } finally { DbClose(db); }
      return found;
    }

    /* Removed stopped downloads: once FDM has saved a download, it takes it
       out of its database when it's removed. So a stopped one that was in
       there and now isn't was removed (looked at now and then, and right
       after FDM says it removed something). */
    static void CheckDatabase(long now) {
      bool removal = removalToCheck > 0 && now >= removalCheckAt;
      if (!removal && now - dbCheckAt < 8000) return;
      dbCheckAt = now;
      List<Dl> idle = Idle();
      if (idle.Count == 0) { removalToCheck = 0; return; }
      HashSet<long> there = InDatabase(idle);
      if (there == null) { if (removal) removalCheckAt = now + 2000; return; } // (busy: again soon)
      List<Dl> missing = new List<Dl>();
      foreach (Dl d in idle) {
        if (there.Contains(d.Id)) d.InDb = true;
        else missing.Add(d);
      }
      foreach (Dl d in missing) {
        // was saved there before, isn't now: removed
        if (d.InDb) { SetState(d, "canceled"); if (removalToCheck > 0) removalToCheck--; }
      }
      if (removal && removalToCheck > 0) {
        List<Dl> unsure = new List<Dl>();
        foreach (Dl d in missing) if (!d.InDb) unsure.Add(d);
        // the only ones that could have been removed
        if (unsure.Count == removalToCheck) foreach (Dl d in unsure) SetState(d, "canceled");
        else if (unsure.Count > 0) Pulse.Say("LOG:FDM downloads: " + removalToCheck + " stopped download(s) removed; can't tell which of " + unsure.Count + " (hide them from the downloads menu)");
        removalToCheck = 0;
      } else if (removal) removalToCheck = 0;
    }

    /* Hide one from the bar (a stopped download you've dealt with in FDM). */
    public static void Hide(long id) {
      lock (gate) { LoadHidden(); hidden.Add(id); dls.Remove(id); SaveHidden(); }
    }
    // (kept in a file: FDM never reuses a download's number, so a hidden one
    // stays hidden after Pane Killer restarts)
    static bool hiddenLoaded = false;
    static string HiddenFile() {
      return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RetroBar\\fdm-hidden.txt");
    }
    static void LoadHidden() {
      if (hiddenLoaded) return;
      hiddenLoaded = true;
      try {
        if (!File.Exists(HiddenFile())) return;
        foreach (string l in File.ReadAllLines(HiddenFile())) { long n; if (long.TryParse(l.Trim(), out n)) hidden.Add(n); }
      } catch (Exception) { }
    }
    static void SaveHidden() {
      try {
        List<long> keep = new List<long>(hidden);
        keep.Sort();
        if (keep.Count > 300) keep = keep.GetRange(keep.Count - 300, 300);
        List<string> lines = new List<string>();
        foreach (long n in keep) lines.Add(n.ToString(CultureInfo.InvariantCulture));
        File.WriteAllLines(HiddenFile(), lines.ToArray());
      } catch (Exception) { }
    }

    static void Feed(string line) {
      Match m = lineRe.Match(line);
      if (!m.Success) return;
      DateTime at;
      if (DateTime.TryParse(m.Groups[1].Value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out at)) lineAt = at;
      SettleRemoval();
      string kind = m.Groups[2].Value, msg = m.Groups[4].Value;
      if (kind == "AbstractDownloadsManager") {
        Match r = removeRe.Match(msg);
        if (r.Success) { removeLeft += int.Parse(r.Groups[1].Value); removeAt = lineAt; }
        return;
      }
      long id;
      if (!m.Groups[3].Success || !long.TryParse(m.Groups[3].Value, out id)) return;
      bool builder = kind == "AbstractFinalDownloadBuilder";
      if (!builder && !kind.EndsWith("Download")) return;
      if (hidden.Contains(id)) {
        if (msg != "running: 1") return;
        hidden.Remove(id); // going again: back on the bar
        SaveHidden();
      }
      Dl d;
      if (!dls.TryGetValue(id, out d)) { d = new Dl(); d.Id = id; dls[id] = d; }
      // (while a download is being set up, FDM starts and stops it once to
      // look at it: that's not a pause)
      if (builder) { if (msg.StartsWith("building")) d.Building = true; else if (msg.StartsWith("finished")) d.Building = false; return; }
      bool ended = d.State == "done" || d.State == "canceled";
      if (msg == "running: 1") { d.Running = true; d.UserStop = false; if (!d.Building) SetState(d, "downloading"); }
      else if (msg == "stopping...") {
        if (d.Building || ended) return;
        if (removeLeft > 0 && (lineAt - removeAt).TotalSeconds < 1.5) { removeLeft--; SetState(d, "canceled"); }
        else d.UserStop = true;
      } else if (msg == "running: 0") {
        d.Running = false;
        if (d.Building || ended) return;
        SetState(d, d.UserStop ? "paused" : "failed");
        d.UserStop = false;
      } else if (msg == "finished") { d.Running = false; SetState(d, "done"); }
      else if (msg.StartsWith("section #")) {
        Match s = secRe.Match(msg);
        if (s.Success) {
          int k = int.Parse(s.Groups[1].Value);
          long off = long.Parse(s.Groups[3].Value), size = long.Parse(s.Groups[4].Value), done = long.Parse(s.Groups[5].Value);
          d.SecDone[k] = Math.Max(0, done);
          if (size > 0) d.Total = Math.Max(d.Total, off + size);
        }
      } else if (msg.StartsWith("creating section")) {
        Match s = createRe.Match(msg);
        if (s.Success) {
          long off = long.Parse(s.Groups[2].Value), size = long.Parse(s.Groups[3].Value);
          if (size > 0) d.Total = Math.Max(d.Total, off + size);
        }
      } else {
        string lo = msg.ToLowerInvariant();
        if (lo.StartsWith("content-length:")) {
          long n;
          if (d.Total == 0 && long.TryParse(msg.Substring(15).Trim(), out n)) d.Total = n;
        } else if (lo.StartsWith("content-range:")) {
          Match r = Regex.Match(msg, @"/(\d+)\s*$");
          long n;
          if (r.Success && long.TryParse(r.Groups[1].Value, out n)) d.Total = Math.Max(d.Total, n);
        } else if (lo.StartsWith("content-disposition:")) {
          string n = NameFromDisposition(msg);
          if (!string.IsNullOrEmpty(n)) d.Name = n;
        } else if (msg.StartsWith("GET ") && d.Name.Length == 0) {
          // the address's last part (it can have spaces in it)
          string p = msg.Substring(4);
          int h = p.LastIndexOf(" HTTP/");
          if (h > 0) p = p.Substring(0, h);
          int q = p.IndexOf('?');
          if (q >= 0) p = p.Substring(0, q);
          p = p.TrimEnd('/');
          int slash = p.LastIndexOf('/');
          if (slash >= 0) p = p.Substring(slash + 1);
          try { p = Uri.UnescapeDataString(p); } catch (Exception) { }
          if (p.Length > 0) d.Name = p;
        }
      }
    }

    // read what FDM has added to its log since last time
    static void ReadLog() {
      using (FileStream fs = new FileStream(logPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
        if (fs.Length < logPos) { logPos = 0; partial = ""; dls.Clear(); } // started over
        if (fs.Length > logPos) {
          fs.Seek(logPos, SeekOrigin.Begin);
          byte[] buf = new byte[(int)Math.Min(fs.Length - logPos, 64L * 1024 * 1024)];
          int got = 0;
          while (got < buf.Length) { int n = fs.Read(buf, got, buf.Length - got); if (n <= 0) break; got += n; }
          logPos += got;
          string text = partial + Encoding.UTF8.GetString(buf, 0, got);
          int last = text.LastIndexOf('\n');
          if (last < 0) partial = text;
          else {
            partial = text.Substring(last + 1);
            foreach (string raw in text.Substring(0, last).Split('\n')) Feed(raw.TrimEnd('\r'));
          }
        }
      }
      // (a removal with nothing after it in the log)
      DateTime keep = lineAt;
      lineAt = DateTime.Now;
      SettleRemoval();
      lineAt = keep;
    }

    static bool Written(out ulong bytes) {
      bytes = 0;
      IntPtr h = OpenProcess(0x1000 /* query limited information */, false, pid);
      if (h == IntPtr.Zero) return false;
      try { IoCounters c; if (!GetProcessIoCounters(h, out c)) return false; bytes = c.WriteBytes; return true; }
      finally { CloseHandle(h); }
    }

    static void Forget() {
      dls.Clear(); logPath = null; exePath = null; logPos = 0; partial = ""; haveWritten = false; removeLeft = 0; removalToCheck = 0;
    }

    public static string Poll() {
      lock (gate) {
        long now = Now();
        // which FDM is running (looked at every few seconds)
        if (now - procCheckAt > 4000 || pid == 0) {
          procCheckAt = now;
          int found = 0;
          try {
            Process[] ps = Process.GetProcessesByName("fdm");
            foreach (Process p in ps) {
              if (found == 0) { found = p.Id; if (exePath == null) { try { exePath = p.MainModule.FileName; } catch (Exception) { } } }
              p.Dispose();
            }
          } catch (Exception) { }
          if (found != pid) { Forget(); pid = found; }
          if (pid != 0 && logPath == null) {
            logPath = FindLog(pid);
            if (logPath == null) Problem("FDM is running but its log isn't in " + Path.Combine(DataDir(), "logs"));
            else {
              LoadHidden();
              Pulse.Say("LOG:FDM downloads: following " + Path.GetFileName(logPath));
              // (what happened before now is history: don't replay it)
              try { ReadLog(); } catch (Exception) { }
              foreach (Dl d in dls.Values) d.Announced = true;
            }
          }
        }
        if (pid == 0) return "{\"fdm\":false,\"items\":[]}";
        if (logPath == null) return "{\"fdm\":true,\"items\":[]}";
        try { ReadLog(); } catch (Exception e) { Problem("couldn't read FDM's log: " + e.Message); return "{\"fdm\":true,\"items\":[]}"; }
        try { CheckDatabase(now); } catch (Exception) { }

        // what FDM has written to disk since last time goes to the running
        // downloads (shared by how much each has left)
        List<Dl> run = new List<Dl>();
        foreach (Dl d in dls.Values) if (d.State == "downloading" && d.Total > 0) run.Add(d);
        ulong written;
        double dt = Math.Max(0.05, (now - lastAt) / 1000.0);
        double added = 0;
        if (Written(out written)) {
          if (haveWritten && written >= lastWritten) added = written - lastWritten;
          lastWritten = written; haveWritten = true;
        }
        lastAt = now;
        double left = 0;
        foreach (Dl d in dls.Values) d.Est = Math.Min(d.Total > 0 ? d.Total : double.MaxValue, Math.Max(d.Est, d.Logged));
        foreach (Dl d in run) left += Math.Max(0, d.Total - d.Est);
        if (left > 0 && added > 0)
          foreach (Dl d in run) d.Est = Math.Min(d.Total, d.Est + added * Math.Max(0, d.Total - d.Est) / left);
        foreach (Dl d in dls.Values) {
          if (d.State == "done" && d.Total > 0) d.Est = d.Total;
          double inst = d.LastEst >= 0 && d.State == "downloading" ? Math.Max(0, (d.Est - d.LastEst) / dt) : 0;
          d.Speed = d.State != "downloading" ? 0 : d.Speed <= 0 ? inst : d.Speed * 0.75 + inst * 0.25;
          d.LastEst = d.Est;
        }

        // going, paused or failed downloads; finished or removed ones for a
        // little while (so the bar can show it happening)
        StringBuilder sb = new StringBuilder("{\"fdm\":true,\"items\":[");
        bool first = true;
        DateTime nowAt = DateTime.Now;
        List<long> gone = new List<long>();
        foreach (Dl d in dls.Values) {
          if (d.State == "starting") continue;
          double age = (nowAt - d.ChangedAt).TotalSeconds;
          if ((d.State == "done" || d.State == "canceled") && age > 20) { gone.Add(d.Id); continue; }
          if (!first) sb.Append(','); first = false;
          sb.Append("{\"id\":").Append(d.Id).Append(",\"name\":").Append(Json.Q(Label(d)))
            .Append(",\"state\":").Append(Json.Q(d.State))
            .Append(",\"age\":").Append(((long)Math.Max(0, age * 1000)).ToString(CultureInfo.InvariantCulture))
            .Append(",\"done\":").Append(((long)d.Est).ToString(CultureInfo.InvariantCulture))
            .Append(",\"total\":").Append(d.Total)
            .Append(",\"speed\":").Append(((long)d.Speed).ToString(CultureInfo.InvariantCulture)).Append('}');
        }
        foreach (long g in gone) dls.Remove(g);
        return sb.Append("]}").ToString();
      }
    }

    /* Show a finished download's file in Explorer (FDM writes a download
       to its database once it's done: that says which folder it went to).
       Or bring up FDM itself. */
    public static bool Reveal(long id, string name) {
      string dir = null;
      try {
        IntPtr db;
        if (DbOpen(Encoding.UTF8.GetBytes(Path.Combine(DataDir(), "db.sqlite") + "\0"), out db, 1, IntPtr.Zero) == 0) {
          try {
            DbBusy(db, 300);
            IntPtr st;
            if (DbPrepare(db, Encoding.UTF8.GetBytes("SELECT destinationPath FROM downloads WHERE id = " + id + "\0"), -1, out st, IntPtr.Zero) == 0) {
              try { if (DbStep(st) == 100) { IntPtr p = DbText16(st, 0); if (p != IntPtr.Zero) dir = Marshal.PtrToStringUni(p); } }
              finally { DbFinalize(st); }
            }
          } finally { DbClose(db); }
        } else if (db != IntPtr.Zero) DbClose(db);
      } catch (Exception) { }
      if (string.IsNullOrEmpty(dir)) dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
      dir = dir.Replace('/', '\\');
      if (!string.IsNullOrEmpty(name)) {
        string full = Path.Combine(dir, name);
        if (File.Exists(full) || Directory.Exists(full)) return Win.OpenFileLocation(full);
        // FDM may have renamed it ("name (1).ext"): the newest one like it
        try {
          string stem = Path.GetFileNameWithoutExtension(name), best = null;
          DateTime bestAt = DateTime.MinValue;
          foreach (string f in Directory.GetFiles(dir, stem + "*" + Path.GetExtension(name))) {
            DateTime at = File.GetLastWriteTimeUtc(f);
            if (at > bestAt) { best = f; bestAt = at; }
          }
          if (best != null) return Win.OpenFileLocation(best);
        } catch (Exception) { }
      }
      if (Directory.Exists(dir)) { Front.OpenFolder(dir, null); return true; }
      return OpenApp();
    }

    public static bool OpenApp() {
      string exe = exePath;
      if (string.IsNullOrEmpty(exe) || !File.Exists(exe)) {
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        exe = Path.Combine(pf, "Softdeluxe\\Free Download Manager\\fdm.exe");
      }
      if (!File.Exists(exe)) return false;
      Front.Open(exe); // (FDM shows its window when started again)
      return true;
    }
  }

  /* ---------- Chrome's own downloads (top bar, with FDM's) ----------
     Since Chrome 114, Chrome on Windows locks its profile databases (History
     included) so no other program can read them while it runs. What it
     can't hide is the file it downloads into: "<name>.crdownload" (or
     "Unconfirmed <n>.crdownload" before it knows the name) in the download
     folder, growing as the data comes in, renamed to <name> when it's done
     and deleted when it's cancelled. So that's what's watched, in Chrome's
     download folders (from each profile's Preferences, plus Windows'
     Downloads folder): the name, how much has come in and how fast. Chrome
     doesn't write down the full size anywhere readable, so there's no
     percentage, and a paused download just stops growing. */
  public static class ChromeDls {
    class Dl {
      public string Key, Name = "", Target = "";
      public bool Unconfirmed;
      public string State = "downloading", LastState = "";
      public long Size, LastSize = -1, Total;
      public double Speed;
      public DateTime ChangedAt = DateTime.Now;
      public bool Seen; // looked at at least once
    }
    static readonly object gate = new object();
    static readonly Dictionary<string, Dl> dls = new Dictionary<string, Dl>(StringComparer.OrdinalIgnoreCase);
    static readonly HashSet<string> hidden = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    static bool hiddenLoaded = false;
    static bool running = false;
    static string exePath = null;
    static long procAt = -100000, dirsAt = -100000, lastAt = 0;
    static List<string> folders = new List<string>();
    static string lastFolders = "";

    static long Now() { return Environment.TickCount & 0x7fffffffL; }
    static string UserData() {
      return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google\\Chrome\\User Data");
    }

    [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, uint flags, IntPtr token, out IntPtr path);
    // Windows' Downloads folder (wherever it's been moved to)
    static string WindowsDownloads() {
      IntPtr p;
      try {
        if (SHGetKnownFolderPath(new Guid("374DE290-123F-4565-9164-39C4925E467B"), 0, IntPtr.Zero, out p) == 0) {
          string d = Marshal.PtrToStringUni(p);
          Marshal.FreeCoTaskMem(p);
          return d;
        }
      } catch (Exception) { }
      return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
    }

    // a file Chrome may be writing at that moment: read without getting in its way
    static string ReadShared(string file) {
      using (FileStream f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
      using (StreamReader r = new StreamReader(f, Encoding.UTF8)) return r.ReadToEnd();
    }

    // where Chrome saves downloads: each profile's choice, and Windows' Downloads
    static void FindFolders() {
      List<string> found = new List<string>();
      Action<string> add = d => {
        try {
          if (string.IsNullOrEmpty(d)) return;
          string full = Path.GetFullPath(Environment.ExpandEnvironmentVariables(d)).TrimEnd('\\');
          if (Directory.Exists(full) && !found.Exists(x => string.Equals(x, full, StringComparison.OrdinalIgnoreCase))) found.Add(full);
        } catch (Exception) { }
      };
      try {
        string root = UserData();
        if (Directory.Exists(root))
          foreach (string dir in Directory.GetDirectories(root)) {
            string n = Path.GetFileName(dir);
            if (n != "Default" && !n.StartsWith("Profile ")) continue;
            string prefs = Path.Combine(dir, "Preferences");
            if (!File.Exists(prefs)) continue;
            try {
              string json = ReadShared(prefs);
              // "download": {"default_directory": "…"} (and the last Save As folder)
              foreach (Match m in Regex.Matches(json, "\"(?:default_directory|directory_upgrade_path)\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\""))
                add(Regex.Unescape(m.Groups[1].Value));
            } catch (Exception) { }
          }
      } catch (Exception) { }
      add(WindowsDownloads());
      folders = found;
      string sig = string.Join("|", found.ToArray());
      if (sig != lastFolders) {
        lastFolders = sig;
        Pulse.Say("LOG:Chrome downloads: watching " + (found.Count > 0 ? sig : "no folder"));
      }
    }

    /* The items for the bar (the same shape as FDM's), joined by commas. */
    public static string Items() {
      lock (gate) {
        long now = Now();
        if (now - procAt > 4000) {
          procAt = now;
          bool was = running;
          try {
            Process[] ps = Process.GetProcessesByName("chrome");
            running = ps.Length > 0;
            foreach (Process p in ps) { if (exePath == null) { try { exePath = p.MainModule.FileName; } catch (Exception) { } } p.Dispose(); }
          } catch (Exception) { running = false; }
          if (!was && running) dirsAt = -100000;
        }
        // (once Chrome has closed, what was going is history)
        if (!running && dls.Count == 0) return "";
        if (now - dirsAt > 60000) { dirsAt = now; FindFolders(); LoadHidden(); }
        DateTime nowAt = DateTime.Now;
        double dt = Math.Max(0.05, (now - lastAt) / 1000.0);
        lastAt = now;

        // what's being written now
        HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (running)
          foreach (string dir in folders) {
            try {
              foreach (FileInfo f in new DirectoryInfo(dir).EnumerateFiles("*.crdownload")) {
                string key = f.FullName;
                seen.Add(key);
                Dl cur;
                if (!dls.TryGetValue(key, out cur)) {
                  cur = new Dl();
                  cur.Key = key;
                  string bare = f.Name.Substring(0, f.Name.Length - ".crdownload".Length);
                  cur.Unconfirmed = bare.StartsWith("Unconfirmed ", StringComparison.OrdinalIgnoreCase);
                  cur.Name = cur.Unconfirmed ? "" : bare;
                  cur.Target = Path.Combine(dir, bare);
                  dls[key] = cur;
                }
                long size = 0;
                try { f.Refresh(); size = f.Length; } catch (Exception) { }
                cur.Size = size;
              }
            } catch (Exception) { }
          }

        // and what was being written and isn't any more
        foreach (Dl d in new List<Dl>(dls.Values)) {
          if (d.State == "downloading" && !seen.Contains(d.Key)) {
            if (d.Unconfirmed) { dls.Remove(d.Key); continue; } // (renamed once Chrome knew the name)
            if (File.Exists(d.Target)) {
              d.State = "done";
              try { d.Total = new FileInfo(d.Target).Length; } catch (Exception) { d.Total = d.Size; }
              d.Size = d.Total;
            } else d.State = "canceled";
          }
        }

        StringBuilder sb = new StringBuilder();
        foreach (Dl d in new List<Dl>(dls.Values)) {
          if (d.State == "downloading") {
            double inst = d.LastSize >= 0 ? Math.Max(0, (d.Size - d.LastSize) / dt) : 0;
            d.Speed = d.LastSize < 0 ? 0 : d.Speed <= 0 ? inst : d.Speed * 0.7 + inst * 0.3;
            if (d.Speed < 1) d.Speed = 0;
            d.LastSize = d.Size;
          } else d.Speed = 0;
          if (d.State != d.LastState) {
            d.ChangedAt = nowAt;
            if (d.Seen) Pulse.Say("LOG:Chrome download " + d.State + ": " + (d.Name.Length > 0 ? d.Name : Path.GetFileName(d.Key)));
            d.LastState = d.State;
          }
          d.Seen = true;
          double age = (nowAt - d.ChangedAt).TotalSeconds;
          if (d.State != "downloading" && age > 20) { dls.Remove(d.Key); continue; }
          if (hidden.Contains(d.Key)) continue;
          if (sb.Length > 0) sb.Append(',');
          sb.Append("{\"id\":").Append(Json.Q("chrome:" + d.Key)).Append(",\"src\":\"chrome\",\"name\":").Append(Json.Q(d.Name.Length > 0 ? d.Name : "Chrome download"))
            .Append(",\"path\":").Append(Json.Q(d.State == "done" ? d.Target : d.Key))
            .Append(",\"state\":").Append(Json.Q(d.State))
            .Append(",\"age\":").Append(((long)Math.Max(0, age * 1000)).ToString(CultureInfo.InvariantCulture))
            .Append(",\"done\":").Append(d.Size.ToString(CultureInfo.InvariantCulture))
            .Append(",\"total\":").Append(d.Total.ToString(CultureInfo.InvariantCulture))
            .Append(",\"speed\":").Append(((long)d.Speed).ToString(CultureInfo.InvariantCulture)).Append('}');
        }
        return sb.ToString();
      }
    }

    /* Take one off the bar. `id` is "chrome:<file>". */
    public static void Hide(string id) {
      lock (gate) {
        LoadHidden();
        string key = id.StartsWith("chrome:") ? id.Substring(7) : id;
        if (key.Length == 0) return;
        hidden.Add(key);
        try { File.WriteAllLines(HiddenFile(), new List<string>(hidden).ToArray()); } catch (Exception) { }
      }
    }
    static string HiddenFile() {
      return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RetroBar\\chrome-hidden.txt");
    }
    static void LoadHidden() {
      if (hiddenLoaded) return;
      hiddenLoaded = true;
      try { if (File.Exists(HiddenFile())) foreach (string l in File.ReadAllLines(HiddenFile())) if (l.Trim().Length > 0) hidden.Add(l.Trim()); } catch (Exception) { }
    }

    /* Chrome's downloads page. */
    public static bool OpenPage() {
      string exe = exePath;
      if (string.IsNullOrEmpty(exe) || !File.Exists(exe)) {
        foreach (string root in new string[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) }) {
          string p = Path.Combine(root, "Google\\Chrome\\Application\\chrome.exe");
          if (File.Exists(p)) { exe = p; break; }
        }
      }
      if (string.IsNullOrEmpty(exe) || !File.Exists(exe)) return false;
      Front.Open(exe, "chrome://downloads");
      return true;
    }
  }

  /* ---------- updates: downloading a release (the main bar's helper) ----------
     The bar finds the release on GitHub (shared/updates.js) and hands over
     its zip's address, size and SHA-256 (GitHub's "digest" for the file).
     This downloads it to RetroBar\\update\\PaneKiller-<version>.zip in the
     background, checks the size and the SHA-256, and reports progress
     (Status). Unpacking and swapping the files is helper.ps1's `updapply`
     plus widget\\update.ps1, after Zebar has closed. Only github.com
     addresses are accepted. */
  public static class Updater {
    static readonly object gate = new object();
    static string state = "idle"; // idle | downloading | ready | error
    static double pct = 0;
    static string error = "", file = "", version = "";

    public static string Dir() {
      return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RetroBar\\update");
    }
    public static string Status() {
      lock (gate)
        return "{\"state\":" + Json.Q(state) + ",\"pct\":" + Math.Round(pct, 3).ToString(CultureInfo.InvariantCulture) +
          ",\"error\":" + Json.Q(error) + ",\"file\":" + Json.Q(file) + ",\"version\":" + Json.Q(version) + "}";
    }
    static void Fail(string msg) { lock (gate) { state = "error"; error = msg; } }

    public static string Start(string url, string ver, long size, string digest) {
      Uri u;
      if (!Uri.TryCreate(url ?? "", UriKind.Absolute, out u) || u.Scheme != "https" ||
          !(u.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase) || u.Host.EndsWith(".github.com", StringComparison.OrdinalIgnoreCase)))
        return "{\"error\":\"That isn\u2019t a GitHub download.\"}";
      if (!Regex.IsMatch(ver ?? "", "^[0-9]+(\\.[0-9]+){1,3}$")) return "{\"error\":\"Odd version number.\"}";
      lock (gate) {
        if (state == "downloading") return Status();
        state = "downloading"; pct = 0; error = ""; version = ver;
        file = Path.Combine(Dir(), "PaneKiller-" + ver + ".zip");
      }
      string target = file;
      Thread t = new Thread(() => {
        try { Run(url, target, size, digest); }
        catch (Exception e) { Fail(e.Message); }
      });
      t.IsBackground = true;
      t.Start();
      return Status();
    }

    static void Run(string url, string target, long size, string digest) {
      Directory.CreateDirectory(Dir());
      // (older downloads)
      foreach (string old in Directory.GetFiles(Dir(), "PaneKiller-*.zip")) { try { File.Delete(old); } catch (Exception) { } }
      try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; } catch (Exception) { }
      string part = target + ".part";
      HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
      req.UserAgent = "PaneKiller-updater";
      req.AllowAutoRedirect = true;
      req.Timeout = 30000;
      req.ReadWriteTimeout = 30000;
      long got = 0;
      using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
      using (Stream src = res.GetResponseStream())
      using (FileStream dst = new FileStream(part, FileMode.Create, FileAccess.Write)) {
        long total = res.ContentLength > 0 ? res.ContentLength : size;
        byte[] buf = new byte[65536];
        int n;
        while ((n = src.Read(buf, 0, buf.Length)) > 0) {
          dst.Write(buf, 0, n);
          got += n;
          if (total > 0) lock (gate) pct = Math.Min(0.99, (double)got / total);
        }
      }
      if (size > 0 && got != size) { File.Delete(part); throw new Exception("The download was the wrong size (" + got + " of " + size + " bytes)."); }
      string want = (digest ?? "").Trim().ToLowerInvariant();
      if (want.StartsWith("sha256:")) {
        string have;
        using (System.Security.Cryptography.SHA256 sha = System.Security.Cryptography.SHA256.Create())
        using (FileStream fs = File.OpenRead(part))
          have = BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
        if (have != want.Substring(7)) { File.Delete(part); throw new Exception("The download didn\u2019t match the release (its SHA-256 is different), so it wasn\u2019t used."); }
      }
      if (File.Exists(target)) File.Delete(target);
      File.Move(part, target);
      lock (gate) { pct = 1; state = "ready"; }
    }
  }

  /* ---------- feedback (the feedback window) ----------
     The message, the pictures and videos added to it, Pane Killer's log
     files and some details about this PC, posted to the Discord channel
     whose webhook is in config.json (next to zpack.json; tools\\set-feedback-
     link.cmd writes it). Discord takes 10 MB per message on a server
     without boosts, so: a video over that is shrunk with ffmpeg, a big
     picture is saved again as a JPEG, and the files go in as many messages
     as it takes. Runs on its own thread; the window asks how it's going. */
  public static class Feedback {
    const long Limit = 9 * 1024 * 1024 + 512 * 1024; // what goes in one message (under 10 MB)
    const long VideoTarget = 8 * 1024 * 1024 + 768 * 1024; // what a shrunk video aims for
    static readonly object gate = new object();
    static string state = "idle", step = "", error = "", code = "";
    static double pct = -1;
    static DateTime lastSent = DateTime.MinValue;

    static string Dir() {
      string d = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RetroBar\\feedback");
      Directory.CreateDirectory(d);
      return d;
    }

    /* A file from the window (see Server: POST /<token>/upload?name=…),
       saved to the feedback folder. Files from earlier than a day ago go. */
    public static string Receive(Stream s, long len, string path) {
      if (len <= 0 || len > 2L * 1024 * 1024 * 1024) throw new Exception("That file is too large.");
      string name = "file";
      int q = path.IndexOf("name=");
      if (q >= 0) name = Uri.UnescapeDataString(path.Substring(q + 5).Split('&')[0]);
      name = Regex.Replace(Path.GetFileName(name), "[^\\w\\-. ()]", "_");
      if (name.Length == 0 || name.Length > 120) name = "file" + Path.GetExtension(name);
      string dir = Dir();
      try {
        foreach (string old in Directory.GetFiles(dir))
          if ((DateTime.Now - File.GetLastWriteTime(old)).TotalHours > 24) File.Delete(old);
      } catch (Exception) { }
      string file = Path.Combine(dir, Guid.NewGuid().ToString("N").Substring(0, 8) + "-" + name);
      using (FileStream f = File.Create(file)) {
        byte[] buf = new byte[81920];
        long left = len;
        while (left > 0) {
          int n = s.Read(buf, 0, (int)Math.Min(buf.Length, left));
          if (n <= 0) break;
          f.Write(buf, 0, n);
          left -= n;
        }
        if (left > 0) { f.Close(); File.Delete(file); throw new Exception("The file didn't arrive in full."); }
      }
      return file;
    }

    static readonly byte[] Key = Encoding.ASCII.GetBytes("PaneKiller-feedback");
    // config.json's "feedback": "pk1:<base64>" (the webhook, lightly hidden)
    public static string Webhook(string packDir) {
      try {
        string cfg = Path.Combine(packDir ?? "", "config.json");
        if (!File.Exists(cfg)) return null;
        Match m = Regex.Match(File.ReadAllText(cfg), "\"feedback\"\\s*:\\s*\"pk1:([A-Za-z0-9+/=]+)\"");
        if (!m.Success) return null;
        byte[] b = Convert.FromBase64String(m.Groups[1].Value);
        for (int i = 0; i < b.Length; i++) b[i] ^= Key[i % Key.Length];
        string url = Encoding.UTF8.GetString(b);
        return Regex.IsMatch(url, "^https://(discord|discordapp|ptb\\.discord|canary\\.discord)\\.com/api/webhooks/\\d+/[\\w-]+$") ? url : null;
      } catch (Exception) { return null; }
    }

    // for the window: is it set up, and how big the logs are
    public static string Info(string packDir, string ffmpeg) {
      long logs = 0;
      try { foreach (string f in LogFiles()) logs += Math.Min(new FileInfo(f).Length, 400 * 1024); } catch (Exception) { }
      return "{\"ready\":" + (Webhook(packDir) != null ? "true" : "false") +
        ",\"ffmpeg\":" + (!string.IsNullOrEmpty(ffmpeg) && File.Exists(ffmpeg) ? "true" : "false") +
        ",\"logs\":" + logs + ",\"os\":" + Json.Q(OsName()) + "}";
    }

    static List<string> LogFiles() {
      List<string> l = new List<string>();
      string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RetroBar");
      string logs = Path.Combine(root, "logs");
      if (Directory.Exists(logs)) foreach (string f in Directory.GetFiles(logs, "*.log")) l.Add(f);
      string be = Path.Combine(root, "build-errors.txt");
      if (File.Exists(be)) l.Add(be);
      return l;
    }

    static string OsName() {
      try {
        using (Microsoft.Win32.RegistryKey k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")) {
          string product = (k.GetValue("ProductName") ?? "Windows").ToString();
          string build = (k.GetValue("CurrentBuildNumber") ?? "").ToString();
          int b;
          // (Windows 11 still says "Windows 10" here)
          if (int.TryParse(build, out b) && b >= 22000) product = product.Replace("Windows 10", "Windows 11");
          string disp = (k.GetValue("DisplayVersion") ?? "").ToString();
          return product + (disp.Length > 0 ? " " + disp : "") + " (build " + build + ")";
        }
      } catch (Exception) { return Environment.OSVersion.VersionString; }
    }

    public static string Status() {
      lock (gate)
        return "{\"state\":" + Json.Q(state) + ",\"step\":" + Json.Q(step) + ",\"pct\":" + Math.Round(pct, 3).ToString(CultureInfo.InvariantCulture) +
          ",\"error\":" + Json.Q(error) + ",\"code\":" + Json.Q(code) + "}";
    }
    static void Set(string st, string stp, double p) { lock (gate) { state = st; step = stp; pct = p; } }
    static void Fail(string c, string msg) { lock (gate) { state = "error"; code = c; error = msg; step = ""; pct = -1; } }

    /* Start sending. kind: bug / idea / other. info: details from the
       window (Pane Killer's version, screens, settings). */
    public static string Start(string kind, string name, string message, string[] files, bool logs, string info, string packDir, string ffmpeg) {
      lock (gate) {
        if (state == "working") return "{\"error\":\"busy\"}";
        if ((DateTime.Now - lastSent).TotalSeconds < 30) return "{\"error\":\"too-soon\"}";
        state = "working"; step = "Getting ready\u2026"; pct = -1; error = ""; code = "";
      }
      string hook = Webhook(packDir);
      if (hook == null) { Fail("not-set-up", "Feedback isn\u2019t set up in this copy of Pane Killer."); return Status(); }
      Thread t = new Thread(() => {
        try { Run(hook, kind, name, message, files ?? new string[0], logs, info, ffmpeg); }
        catch (Exception e) { Fail("failed", e.Message); }
      });
      t.IsBackground = true;
      t.Start();
      return Status();
    }

    class Part { public string Path, Name; public long Size; public bool Temp; }

    static void Run(string hook, string kind, string name, string message, string[] files, bool logs, string info, string ffmpeg) {
      List<Part> parts = new List<Part>();
      string work = Path.Combine(Dir(), "send-" + DateTime.Now.ToString("HHmmss"));
      Directory.CreateDirectory(work);
      try {
        // the pictures and videos: small enough for Discord
        int n = 0;
        foreach (string f in files) {
          n++;
          if (!File.Exists(f)) continue;
          string shown = System.IO.Path.GetFileName(f);
          if (shown.Length > 9 && shown[8] == '-') shown = shown.Substring(9); // (the upload's prefix)
          long size = new FileInfo(f).Length;
          string ext = System.IO.Path.GetExtension(f).ToLowerInvariant();
          if (size <= Limit) { parts.Add(new Part { Path = f, Name = shown, Size = size }); continue; }
          if (IsVideo(ext)) {
            if (string.IsNullOrEmpty(ffmpeg) || !File.Exists(ffmpeg)) { Fail("no-ffmpeg", shown); return; }
            string outFile = System.IO.Path.Combine(work, System.IO.Path.GetFileNameWithoutExtension(shown) + ".mp4");
            string why = Shrink(ffmpeg, f, outFile, shown, n, files.Length);
            if (why != null) { Fail(why, shown); return; }
            parts.Add(new Part { Path = outFile, Name = System.IO.Path.GetFileName(outFile), Size = new FileInfo(outFile).Length, Temp = true });
          } else if (IsPicture(ext)) {
            Set("working", "Making \u201C" + shown + "\u201D smaller\u2026", -1);
            string outFile = System.IO.Path.Combine(work, System.IO.Path.GetFileNameWithoutExtension(shown) + ".jpg");
            if (!Jpeg(f, outFile)) { Fail("too-big", shown); return; }
            parts.Add(new Part { Path = outFile, Name = System.IO.Path.GetFileName(outFile), Size = new FileInfo(outFile).Length, Temp = true });
          } else { Fail("too-big", shown); return; }
        }

        // the details, and the logs (the last part of each)
        Set("working", "Adding the details\u2026", -1);
        StringBuilder sys = new StringBuilder();
        sys.AppendLine("Windows: " + OsName());
        sys.AppendLine("64-bit: " + Environment.Is64BitOperatingSystem + ", processors: " + Environment.ProcessorCount);
        try { foreach (System.Windows.Forms.Screen sc in System.Windows.Forms.Screen.AllScreens) sys.AppendLine("Screen: " + sc.Bounds.Width + "x" + sc.Bounds.Height + (sc.Primary ? " (main)" : "")); } catch (Exception) { }
        sys.AppendLine("Sent: " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss zzz"));
        sys.AppendLine();
        sys.Append(info ?? "");
        string sysFile = System.IO.Path.Combine(work, "details.txt");
        File.WriteAllText(sysFile, sys.ToString(), new UTF8Encoding(false));
        parts.Add(new Part { Path = sysFile, Name = "details.txt", Size = new FileInfo(sysFile).Length, Temp = true });
        if (logs)
          foreach (string f in LogFiles()) {
            string outFile = System.IO.Path.Combine(work, System.IO.Path.GetFileName(f) + (f.EndsWith(".log") ? ".txt" : ""));
            if (!Tail(f, outFile, 400 * 1024)) continue;
            parts.Add(new Part { Path = outFile, Name = System.IO.Path.GetFileName(outFile), Size = new FileInfo(outFile).Length, Temp = true });
          }

        // the message itself
        string label = kind == "bug" ? "\uD83D\uDC1E **Something\u2019s wrong**" : kind == "idea" ? "\uD83D\uDCA1 **Idea**" : "\uD83D\uDCAC **Feedback**";
        string who = string.IsNullOrWhiteSpace(name) ? "someone" : name.Trim();
        if (who.Length > 60) who = who.Substring(0, 60);
        string head = label + " from **" + Esc(who) + "**";
        Match ver = Regex.Match(info ?? "", "Pane Killer: ([^\\r\\n]+)");
        if (ver.Success) head += " \u00B7 Pane Killer " + ver.Groups[1].Value.Trim();
        head += " \u00B7 " + OsName();
        string body = (message ?? "").Trim();
        if (body.Length > 1700) {
          string mf = System.IO.Path.Combine(work, "message.txt");
          File.WriteAllText(mf, body, new UTF8Encoding(false));
          parts.Insert(0, new Part { Path = mf, Name = "message.txt", Size = new FileInfo(mf).Length, Temp = true });
          body = body.Substring(0, 1500) + "\u2026\n*(the whole message is in message.txt)*";
        }
        string first = head + (body.Length > 0 ? "\n>>> " + body : "");

        // as few messages as it takes: up to 10 files and under 10 MB each
        List<List<Part>> batches = new List<List<Part>>();
        List<Part> cur = new List<Part>();
        long curSize = 0;
        foreach (Part pt in parts) {
          if (cur.Count > 0 && (cur.Count >= 10 || curSize + pt.Size > Limit)) { batches.Add(cur); cur = new List<Part>(); curSize = 0; }
          cur.Add(pt);
          curSize += pt.Size;
        }
        if (cur.Count > 0) batches.Add(cur);
        if (batches.Count == 0) batches.Add(new List<Part>());
        for (int i = 0; i < batches.Count; i++) {
          Set("working", batches.Count > 1 ? "Sending (" + (i + 1) + " of " + batches.Count + ")\u2026" : "Sending\u2026", (double)i / batches.Count);
          string text = i == 0 ? first : "*(more from " + Esc(who) + ", " + (i + 1) + " of " + batches.Count + ")*";
          Post(hook, text, batches[i]);
        }
        lock (gate) { lastSent = DateTime.Now; state = "done"; step = ""; pct = 1; }
      } finally {
        try { Directory.Delete(work, true); } catch (Exception) { }
        foreach (string f in files) { try { if (f.StartsWith(Dir(), StringComparison.OrdinalIgnoreCase)) File.Delete(f); } catch (Exception) { } }
      }
    }

    static string Esc(string t) { return Regex.Replace(t, "([*_`~|>\\\\])", "\\$1").Replace("@", "@\u200b"); }
    static bool IsVideo(string ext) { return Array.IndexOf(new string[] { ".mp4", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".m4v", ".gif", ".flv", ".3gp" }, ext) >= 0; }
    static bool IsPicture(string ext) { return Array.IndexOf(new string[] { ".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff" }, ext) >= 0; }

    // the last `max` bytes of a log (it may be being written to)
    static bool Tail(string from, string to, long max) {
      try {
        using (FileStream f = new FileStream(from, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
          long start = Math.Max(0, f.Length - max);
          f.Seek(start, SeekOrigin.Begin);
          byte[] b = new byte[f.Length - start];
          int got = 0;
          while (got < b.Length) { int n = f.Read(b, got, b.Length - got); if (n <= 0) break; got += n; }
          int skip = 0;
          if (start > 0) { while (skip < got && b[skip] != (byte)'\n') skip++; skip = Math.Min(got, skip + 1); } // (from a whole line)
          using (FileStream o = File.Create(to)) o.Write(b, skip, got - skip);
        }
        return true;
      } catch (Exception) { return false; }
    }

    // a big picture again as a JPEG (smaller each try)
    static bool Jpeg(string from, string to) {
      try {
        using (System.Drawing.Image img = System.Drawing.Image.FromFile(from)) {
          System.Drawing.Imaging.ImageCodecInfo jpg = null;
          foreach (System.Drawing.Imaging.ImageCodecInfo ci in System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders()) if (ci.MimeType == "image/jpeg") jpg = ci;
          int w = img.Width, h = img.Height;
          long[] qualities = { 88, 80, 70, 60 };
          for (int pass = 0; pass < 6; pass++) {
            double k = Math.Min(1.0, 3840.0 / Math.Max(w, h)) * Math.Pow(0.8, Math.Max(0, pass - 3));
            using (System.Drawing.Bitmap bmp = new System.Drawing.Bitmap(img, Math.Max(1, (int)(w * k)), Math.Max(1, (int)(h * k)))) {
              System.Drawing.Imaging.EncoderParameters ep = new System.Drawing.Imaging.EncoderParameters(1);
              ep.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, qualities[Math.Min(pass, 3)]);
              bmp.Save(to, jpg, ep);
            }
            if (new FileInfo(to).Length <= Limit) return true;
          }
        }
      } catch (Exception) { }
      return false;
    }

    /* A video under the limit: a bit rate that fits its length, smaller
       frames for low rates, H.264 + AAC (it plays right in Discord). One
       more try at a lower rate if it came out too big. */
    static string Shrink(string ffmpeg, string from, string to, string shown, int n, int count) {
      double secs = Duration(ffmpeg, from);
      if (secs <= 0) return "unreadable";
      double rate = 1.0;
      for (int pass = 0; pass < 3; pass++) {
        double totalKbps = VideoTarget * 8 / 1000.0 / secs * rate;
        int audio = totalKbps > 400 ? 96 : totalKbps > 160 ? 48 : 0;
        int video = (int)(totalKbps - audio);
        if (video < 90) return "too-long";
        int width = video < 450 ? 854 : video < 1400 ? 1280 : 1920;
        string args = "-hide_banner -y -i \"" + from + "\" -vf \"scale='min(" + width + ",iw)':-2\" -fpsmax 30 " +
          "-c:v libx264 -preset veryfast -b:v " + video + "k -maxrate " + (int)(video * 1.3) + "k -bufsize " + video * 2 + "k -pix_fmt yuv420p " +
          (audio > 0 ? "-c:a aac -b:a " + audio + "k " : "-an ") + "-movflags +faststart \"" + to + "\"";
        string label = "Shrinking \u201C" + shown + "\u201D" + (count > 1 ? " (" + n + " of " + count + ")" : "") + (pass > 0 ? ", again" : "") + "\u2026";
        Set("working", label, 0);
        if (!RunFfmpeg(ffmpeg, args, secs, label)) return "shrink-failed";
        if (File.Exists(to) && new FileInfo(to).Length <= Limit) return null;
        rate *= 0.72;
      }
      return "shrink-failed";
    }

    static double Duration(string ffmpeg, string file) {
      try {
        ProcessStartInfo si = new ProcessStartInfo(ffmpeg, "-hide_banner -i \"" + file + "\"");
        si.UseShellExecute = false; si.CreateNoWindow = true; si.RedirectStandardError = true;
        using (Process p = Process.Start(si)) {
          string err = p.StandardError.ReadToEnd();
          p.WaitForExit(15000);
          Match m = Regex.Match(err, "Duration: (\\d+):(\\d+):(\\d+(?:\\.\\d+)?)");
          if (m.Success) return int.Parse(m.Groups[1].Value) * 3600 + int.Parse(m.Groups[2].Value) * 60 + double.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
        }
      } catch (Exception) { }
      return 0;
    }

    static bool RunFfmpeg(string ffmpeg, string args, double secs, string label) {
      try {
        ProcessStartInfo si = new ProcessStartInfo(ffmpeg, args);
        si.UseShellExecute = false; si.CreateNoWindow = true; si.RedirectStandardError = true;
        using (Process p = Process.Start(si)) {
          // its progress ("time=00:00:12.34") goes to stderr, a line at a time
          StringBuilder line = new StringBuilder();
          int ch;
          while ((ch = p.StandardError.Read()) >= 0) {
            if (ch == '\r' || ch == '\n') {
              Match m = Regex.Match(line.ToString(), "time=(\\d+):(\\d+):(\\d+(?:\\.\\d+)?)");
              if (m.Success) {
                double at = int.Parse(m.Groups[1].Value) * 3600 + int.Parse(m.Groups[2].Value) * 60 + double.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
                Set("working", label, Math.Min(0.99, at / secs));
              }
              line.Length = 0;
            } else line.Append((char)ch);
          }
          p.WaitForExit();
          return p.ExitCode == 0;
        }
      } catch (Exception) { return false; }
    }

    // one message to the webhook: its text and its files (multipart)
    static void Post(string hook, string text, List<Part> files) {
      try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; } catch (Exception) { }
      string payload = "{\"content\":" + Json.Q(text.Length > 1990 ? text.Substring(0, 1990) : text) +
        ",\"username\":\"Pane Killer feedback\",\"allowed_mentions\":{\"parse\":[]}}";
      for (int attempt = 0; attempt < 4; attempt++) {
        string boundary = "----PaneKiller" + Guid.NewGuid().ToString("N");
        HttpWebRequest req = (HttpWebRequest)WebRequest.Create(hook + "?wait=true");
        req.Method = "POST";
        req.ContentType = "multipart/form-data; boundary=" + boundary;
        req.Timeout = 120000;
        req.ReadWriteTimeout = 300000;
        req.AllowWriteStreamBuffering = false;
        req.UserAgent = "PaneKiller-Feedback";
        List<byte[]> heads = new List<byte[]>();
        long length = 0;
        byte[] jsonHead = Encoding.UTF8.GetBytes("--" + boundary + "\r\nContent-Disposition: form-data; name=\"payload_json\"\r\nContent-Type: application/json\r\n\r\n" + payload + "\r\n");
        length += jsonHead.Length;
        for (int i = 0; i < files.Count; i++) {
          string fname = files[i].Name.Replace("\"", "'");
          byte[] h = Encoding.UTF8.GetBytes("--" + boundary + "\r\nContent-Disposition: form-data; name=\"files[" + i + "]\"; filename=\"" + fname + "\"\r\nContent-Type: application/octet-stream\r\n\r\n");
          heads.Add(h);
          length += h.Length + new FileInfo(files[i].Path).Length + 2;
        }
        byte[] end = Encoding.ASCII.GetBytes("--" + boundary + "--\r\n");
        length += end.Length;
        req.ContentLength = length;
        try {
          using (Stream rs = req.GetRequestStream()) {
            rs.Write(jsonHead, 0, jsonHead.Length);
            for (int j = 0; j < files.Count; j++) {
              rs.Write(heads[j], 0, heads[j].Length);
              using (FileStream f = File.OpenRead(files[j].Path)) f.CopyTo(rs);
              rs.Write(new byte[] { 13, 10 }, 0, 2);
            }
            rs.Write(end, 0, end.Length);
          }
          using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse()) { }
          return;
        } catch (WebException we) {
          HttpWebResponse r = we.Response as HttpWebResponse;
          int status = r != null ? (int)r.StatusCode : 0;
          string detail = "";
          try { if (r != null) using (StreamReader sr = new StreamReader(r.GetResponseStream())) detail = sr.ReadToEnd(); } catch (Exception) { }
          if (status == 429) {
            Match m = Regex.Match(detail, "\"retry_after\"\\s*:\\s*([\\d.]+)");
            double wait = m.Success ? double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) : 2;
            Thread.Sleep((int)Math.Min(30000, wait * 1000 + 250));
            continue;
          }
          if (status == 404 || status == 401) throw new Exception("The feedback link no longer works (it may have been deleted).");
          if (status == 413) throw new Exception("Discord said the files were too large.");
          if (status == 0 && attempt < 2) { Thread.Sleep(1500); continue; }
          throw new Exception(status > 0 ? "Discord answered " + status + "." : "Couldn\u2019t reach Discord (" + we.Message + ").");
        }
      }
      throw new Exception("Discord kept asking to wait. Try again in a minute.");
    }
  }

  /* ---------- Windows' own notification pop-ups (the notify helper) ----------
     Pane Killer shows every notification itself (it reads Windows'
     notification database), so Windows' own banners would show each one
     twice. Rather than editing every app's registry keys, Pane Killer asks
     Windows' own WpnUserService (CLSID_QuietHoursSettings / IQuietHoursSettings)
     to switch to Microsoft.QuietHoursProfile.AlarmsOnly while running.
     - Notifications still go straight into Notification Center (wpndatabase.db),
       so Pane Killer receives every single one.
     - Alarms still ring and show their snooze banner natively.
     - Zero per-app registry mutations, zero polling, works without admin.
     - The previous profile is saved in RetroBar\dnd-backup.txt and restored
       when Pane Killer quits or the setting is turned off (unless the user
       manually changed Do Not Disturb in the meantime).
     - On first run, any legacy RetroBar\banners-backup.txt from earlier
       versions is automatically restored and deleted. */
  public static class Banners {
    [ComImport, Guid("F53321FA-34F8-4B7F-B9A3-361877CB94CF")]
    class QuietHoursSettingsCom { }

    [ComImport, Guid("6BFF4732-81EC-4FFB-AE67-B6C1BC29631F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IQuietHoursSettings {
      [PreserveSig] int get_UserSelectedProfile([MarshalAs(UnmanagedType.LPWStr)] out string profileId);
      [PreserveSig] int put_UserSelectedProfile([MarshalAs(UnmanagedType.LPWStr)] string profileId);
    }

    const string LegacyRoot = "Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings";
    const string ProfileAlarmsOnly = "Microsoft.QuietHoursProfile.AlarmsOnly";
    const string ProfileUnrestricted = "Microsoft.QuietHoursProfile.Unrestricted";
    static readonly object gate = new object();
    static bool on = false;

    static string DataPath(string name) {
      return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RetroBar\\" + name);
    }

    // One-time cleanup of the old per-app ShowBanner=0 method: restores every
    // app recorded in banners-backup.txt and removes that file.
    static void MigrateLegacyBackup() {
      string file = DataPath("banners-backup.txt");
      if (!File.Exists(file)) return;
      int n = 0;
      try {
        string[] lines = File.ReadAllLines(file);
        using (Microsoft.Win32.RegistryKey root = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(LegacyRoot, true)) {
          if (root != null) {
            foreach (string line in lines) {
              int tab = line.LastIndexOf('\t');
              if (tab <= 0) continue;
              string app = line.Substring(0, tab);
              string old = line.Substring(tab + 1).Trim();
              try {
                using (Microsoft.Win32.RegistryKey k = root.OpenSubKey(app, true)) {
                  if (k == null) continue;
                  object v = k.GetValue("ShowBanner");
                  if (v is int && (int)v == 0) {
                    int numVal;
                    if (old == "none") k.DeleteValue("ShowBanner", false);
                    else if (int.TryParse(old, NumberStyles.Integer, CultureInfo.InvariantCulture, out numVal))
                      k.SetValue("ShowBanner", numVal, Microsoft.Win32.RegistryValueKind.DWord);
                    n++;
                  }
                }
              } catch (Exception) { }
            }
          }
        }
        try { File.Delete(file); } catch (Exception) { }
        Pulse.Say("LOG:cleaned up legacy per-app banner overrides (" + n + " app" + (n == 1 ? "" : "s") + " restored)");
      } catch (Exception e) {
        Pulse.Say("LOG:legacy banner cleanup error: " + e.Message);
      }
    }

    static string GetProfile(out string err) {
      err = null;
      object obj = null;
      try {
        obj = new QuietHoursSettingsCom();
        IQuietHoursSettings qh = (IQuietHoursSettings)obj;
        string p;
        int hr = qh.get_UserSelectedProfile(out p);
        if (hr != 0) { err = "get_UserSelectedProfile 0x" + hr.ToString("X8"); return null; }
        return string.IsNullOrEmpty(p) ? ProfileUnrestricted : p;
      } catch (Exception e) {
        err = e.Message;
        return null;
      } finally {
        if (obj != null) try { Marshal.ReleaseComObject(obj); } catch (Exception) { }
      }
    }

    static bool SetProfile(string profile, out string err) {
      err = null;
      object obj = null;
      try {
        obj = new QuietHoursSettingsCom();
        IQuietHoursSettings qh = (IQuietHoursSettings)obj;
        int hr = qh.put_UserSelectedProfile(profile);
        if (hr != 0) { err = "put_UserSelectedProfile 0x" + hr.ToString("X8"); return false; }
        return true;
      } catch (Exception e) {
        err = e.Message;
        return false;
      } finally {
        if (obj != null) try { Marshal.ReleaseComObject(obj); } catch (Exception) { }
      }
    }

    static string ReadSavedProfile() {
      try {
        string f = DataPath("dnd-backup.txt");
        if (!File.Exists(f)) return null;
        string v = File.ReadAllText(f).Trim();
        return v.Length > 0 ? v : null;
      } catch (Exception) { return null; }
    }

    static void SaveProfile(string profile) {
      try {
        string f = DataPath("dnd-backup.txt");
        Directory.CreateDirectory(Path.GetDirectoryName(f));
        File.WriteAllText(f, profile);
      } catch (Exception) { }
    }

    static void DeleteSavedProfile() {
      try {
        string f = DataPath("dnd-backup.txt");
        if (File.Exists(f)) File.Delete(f);
      } catch (Exception) { }
    }

    /* Pane Killer showing notifications instead of Windows (or not). */
    public static string Set(bool want) {
      lock (gate) {
        MigrateLegacyBackup();
        on = want;
        string err = null;
        if (want) {
          string cur = GetProfile(out err);
          if (err == null) {
            string saved = ReadSavedProfile();
            if (saved == null && !string.Equals(cur, ProfileAlarmsOnly, StringComparison.OrdinalIgnoreCase)) {
              SaveProfile(cur);
            }
            if (!string.Equals(cur, ProfileAlarmsOnly, StringComparison.OrdinalIgnoreCase)) {
              if (SetProfile(ProfileAlarmsOnly, out err)) {
                Pulse.Say("LOG:Windows Do Not Disturb set to AlarmsOnly (was " + cur + ")");
              } else {
                DeleteSavedProfile();
                Pulse.Say("LOG:couldn't enable Windows AlarmsOnly DND: " + err);
              }
            }
          } else {
            Pulse.Say("LOG:couldn't read Windows Do Not Disturb profile: " + err);
          }
        } else {
          string saved = ReadSavedProfile();
          if (saved != null) {
            string cur = GetProfile(out err);
            if (err == null) {
              if (string.Equals(cur, ProfileAlarmsOnly, StringComparison.OrdinalIgnoreCase)) {
                if (SetProfile(saved, out err)) {
                  Pulse.Say("LOG:Windows Do Not Disturb restored to " + saved);
                } else {
                  Pulse.Say("LOG:couldn't restore Windows Do Not Disturb: " + err);
                }
              } else {
                Pulse.Say("LOG:Windows Do Not Disturb left as " + cur + " (changed outside Pane Killer)");
              }
            } else {
              Pulse.Say("LOG:couldn't read Windows Do Not Disturb on restore: " + err);
            }
            DeleteSavedProfile();
          }
        }
        return "{\"on\":" + (on && err == null ? "true" : "false") +
          ",\"mode\":\"quiethours\"" +
          (err != null ? ",\"error\":" + Json.Q(err) : "") + "}";
      }
    }

    /* Pane Killer's own app id, so its notifications (the test one) are
       shown as "Pane Killer" with its icon, by Windows and by Pane Killer. */
    public const string AppId = "PaneKiller";
    public static void RegisterSelf(string icon) {
      try {
        using (Microsoft.Win32.RegistryKey k = Microsoft.Win32.Registry.CurrentUser.CreateSubKey("Software\\Classes\\AppUserModelId\\" + AppId)) {
          k.SetValue("DisplayName", "Pane Killer");
          if (icon != null && File.Exists(icon)) k.SetValue("IconUri", icon);
        }
      } catch (Exception) { }
    }

    // Kept for backward compatibility; no per-app prep needed with QuietHours.
    public static void Prepare(string app) { }
  }

  /* ---------- "show desktop" corner (the dock's helper) ----------
     Like the sliver at the far right of the Windows taskbar: push the mouse
     into the bottom-right corner of the main screen and a little bar comes
     out of the edge; click it and every window gets out of the way (click
     it again and they come back): Windows' own "show desktop", through
     Shell.Application.ToggleDesktop. Pane Killer's bar and dock stay (they
     sit above other windows).
     A native window (not a Zebar one), so it needs nothing in Zebar's
     settings. Shown only while the cursor is in the corner (Pulse's loop
     calls Track), never while a game is in front. Never takes the focus. */
  public static class DesktopCorner {
    /* Just the bar: a layered window drawn with per-pixel alpha
       (UpdateLayeredWindow). Everything around the bar is all but
       invisible (alpha 1 of 255), which still catches the mouse, so the
       whole strip is easy to click while only the bar shows. */
    class CornerForm : System.Windows.Forms.Form {
      public bool Hot, Down;
      public System.Drawing.Color Accent = System.Drawing.Color.FromArgb(242, 242, 242);
      public CornerForm() {
        FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = System.Windows.Forms.FormStartPosition.Manual;
        Cursor = System.Windows.Forms.Cursors.Hand;
        Text = "Pane Killer show desktop";
      }
      protected override bool ShowWithoutActivation { get { return true; } }
      protected override System.Windows.Forms.CreateParams CreateParams {
        get {
          System.Windows.Forms.CreateParams cp = base.CreateParams;
          cp.ExStyle |= 0x08000000 | 0x80 | 0x8 | 0x80000; // no activate, tool window, topmost, layered
          return cp;
        }
      }
      protected override void WndProc(ref System.Windows.Forms.Message m) {
        if (m.Msg == 0x0021) { m.Result = new IntPtr(3); return; } // WM_MOUSEACTIVATE: MA_NOACTIVATE
        base.WndProc(ref m);
      }
      protected override void OnPaintBackground(System.Windows.Forms.PaintEventArgs e) { }
      protected override void OnPaint(System.Windows.Forms.PaintEventArgs e) { }

      public void Render() {
        if (!IsHandleCreated || Width <= 0 || Height <= 0) return;
        float sc;
        using (System.Drawing.Graphics dg = CreateGraphics()) sc = dg.DpiX / 96f;
        using (System.Drawing.Bitmap bmp = new System.Drawing.Bitmap(Width, Height, System.Drawing.Imaging.PixelFormat.Format32bppArgb)) {
          using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(bmp)) {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.Clear(System.Drawing.Color.FromArgb(1, 0, 0, 0)); // (invisible, but clickable)
            float w = (Hot || Down ? 4f : 3f) * sc, pad = 10f * sc;
            float x = Width - w - 3f * sc;
            System.Drawing.Color c = Down ? Accent : Hot ? System.Drawing.Color.FromArgb(235, Accent) : System.Drawing.Color.FromArgb(170, Accent);
            using (System.Drawing.Drawing2D.GraphicsPath gp = Pill(x, pad, w, Height - pad * 2)) {
              // a thin dark edge, so it shows on light windows too
              using (System.Drawing.Pen edge = new System.Drawing.Pen(System.Drawing.Color.FromArgb(110, 0, 0, 0), Math.Max(1f, sc)))
                g.DrawPath(edge, gp);
              using (System.Drawing.SolidBrush br = new System.Drawing.SolidBrush(c)) g.FillPath(br, gp);
            }
          }
          Layer(bmp);
        }
      }
      void Layer(System.Drawing.Bitmap bmp) {
        IntPtr screenDc = GetDC(IntPtr.Zero);
        IntPtr memDc = CreateCompatibleDC(screenDc);
        IntPtr hb = IntPtr.Zero, old = IntPtr.Zero;
        try {
          hb = bmp.GetHbitmap(System.Drawing.Color.FromArgb(0));
          old = SelectObject(memDc, hb);
          LPoint pos = new LPoint(); pos.X = Left; pos.Y = Top;
          LPoint src = new LPoint();
          LSize size = new LSize(); size.Cx = bmp.Width; size.Cy = bmp.Height;
          Blend bl = new Blend(); bl.Op = 0; bl.Flags = 0; bl.Alpha = 255; bl.Format = 1; // AC_SRC_OVER, AC_SRC_ALPHA
          UpdateLayeredWindow(Handle, screenDc, ref pos, ref size, memDc, ref src, 0, ref bl, 2); // ULW_ALPHA
        } finally {
          if (old != IntPtr.Zero) SelectObject(memDc, old);
          if (hb != IntPtr.Zero) DeleteObject(hb);
          DeleteDC(memDc);
          ReleaseDC(IntPtr.Zero, screenDc);
        }
      }
      static System.Drawing.Drawing2D.GraphicsPath Pill(float x, float y, float w, float h) {
        System.Drawing.Drawing2D.GraphicsPath gp = new System.Drawing.Drawing2D.GraphicsPath();
        gp.AddArc(x, y, w, w, 180, 180);
        gp.AddArc(x, y + h - w, w, w, 0, 180);
        gp.CloseFigure();
        return gp;
      }
      protected override void OnMouseEnter(EventArgs e) { Hot = true; Render(); base.OnMouseEnter(e); }
      protected override void OnMouseLeave(EventArgs e) { Hot = false; Down = false; Render(); base.OnMouseLeave(e); }
      protected override void OnMouseDown(System.Windows.Forms.MouseEventArgs e) {
        if (e.Button == System.Windows.Forms.MouseButtons.Left) { Down = true; Render(); }
        base.OnMouseDown(e);
      }
      protected override void OnMouseUp(System.Windows.Forms.MouseEventArgs e) {
        bool was = Down;
        Down = false;
        Render();
        if (was && e.Button == System.Windows.Forms.MouseButtons.Left && ClientRectangle.Contains(e.Location)) Toggle();
        base.OnMouseUp(e);
      }
    }
    [StructLayout(LayoutKind.Sequential)] struct LPoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct LSize { public int Cx, Cy; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct Blend { public byte Op, Flags, Alpha, Format; }
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref LPoint pos, ref LSize size, IntPtr src, ref LPoint srcPos, int key, ref Blend blend, int flags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);

    static CornerForm form;
    static volatile bool enabled = true;
    static bool shown;
    static long leftAt;
    static System.Drawing.Color accent = System.Drawing.Color.FromArgb(242, 242, 242);

    public static void Set(bool on, string color) {
      enabled = on;
      System.Drawing.Color c;
      if (TryColor(color, out c)) {
        accent = c;
        CornerForm f = form;
        if (f != null) UiThread.Invoke(() => { f.Accent = c; if (f.Visible) f.Render(); });
      }
      if (!on) Hide();
    }
    static bool TryColor(string s, out System.Drawing.Color c) {
      c = System.Drawing.Color.Empty;
      s = (s ?? "").Trim();
      Match m = Regex.Match(s, "^#([0-9a-fA-F]{6})$");
      if (m.Success) {
        int v = int.Parse(m.Groups[1].Value, NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        c = System.Drawing.Color.FromArgb(255, (v >> 16) & 255, (v >> 8) & 255, v & 255);
        return true;
      }
      m = Regex.Match(s, "^rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)");
      if (m.Success) {
        c = System.Drawing.Color.FromArgb(255, Math.Min(255, int.Parse(m.Groups[1].Value)), Math.Min(255, int.Parse(m.Groups[2].Value)), Math.Min(255, int.Parse(m.Groups[3].Value)));
        return true;
      }
      return false;
    }

    /* Pulse's loop, with the cursor and the dock's screen (every few ms
       while the mouse moves). */
    public static void Track(int x, int y, System.Drawing.Rectangle screen, bool game, long now) {
      if (!enabled || game) { if (shown) Hide(); return; }
      if (!shown) {
        // the very corner: the last few pixels of the right edge, low down
        if (x >= screen.Right - 3 && x < screen.Right + 2 && y >= screen.Bottom - 60 && y < screen.Bottom + 2) Show(screen);
        return;
      }
      CornerForm f = form;
      if (f == null) return;
      System.Drawing.Rectangle r = f.Bounds;
      r.Inflate(10, 10);
      if (r.Contains(x, y)) { leftAt = 0; return; }
      if (leftAt == 0) leftAt = now;
      else if (now - leftAt > 350) Hide();
    }

    static void Show(System.Drawing.Rectangle screen) {
      shown = true;
      leftAt = 0;
      try {
        UiThread.Invoke(() => {
          if (form == null || form.IsDisposed) { form = new CornerForm(); form.Accent = accent; }
          float sc;
          using (System.Drawing.Graphics g = form.CreateGraphics()) sc = g.DpiX / 96f;
          int w = (int)Math.Round(12 * sc), h = (int)Math.Round(72 * sc);
          form.Bounds = new System.Drawing.Rectangle(screen.Right - w, screen.Bottom - h, w, h);
          form.Hot = false;
          form.Down = false;
          form.Show();
          form.Render();
          SetWindowPos(form.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0040); // topmost, no move/size/activate, show
        });
      } catch (Exception) { }
    }
    static void Hide() {
      shown = false;
      try {
        UiThread.Invoke(() => { if (form != null && !form.IsDisposed) form.Hide(); });
      } catch (Exception) { }
    }

    // Windows' own "show desktop" (the same as Win+D)
    public static void Toggle() {
      object sh = null;
      try {
        Type t = Type.GetTypeFromProgID("Shell.Application");
        sh = Activator.CreateInstance(t);
        t.InvokeMember("ToggleDesktop", System.Reflection.BindingFlags.InvokeMethod, null, sh, null);
        Pulse.Say("LOG:show desktop");
      } catch (Exception e) {
        Pulse.Say("LOG:show desktop failed: " + e.Message);
      } finally {
        if (sh != null) try { Marshal.FinalReleaseComObject(sh); } catch (Exception) { }
      }
    }

    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  }

  /* ---------- the timer's ring ----------
     A soft, calm chime: three bell-like notes going up (C, E, G), each a
     sine tone with a few gentle overtones that fades out by itself, then a
     pause. Made right here (no sound file needed) and repeated a few times
     or until it's stopped. Played by Windows itself, so it works whatever
     the page is allowed to play. */
  public static class Chime {
    static byte[] wav;
    static byte[] Make() {
      const int rate = 44100;
      const double length = 2.8; // seconds, with the pause after the notes
      double[] notes = { 523.25, 659.25, 783.99 }; // C5, E5, G5
      double[] starts = { 0.0, 0.22, 0.44 };
      int count = (int)(rate * length);
      double[] mix = new double[count];
      for (int k = 0; k < notes.Length; k++) {
        int from = (int)(rate * starts[k]);
        for (int i = from; i < count; i++) {
          double t = (double)(i - from) / rate;
          // a quick but soft start (no click), then a long, even fade
          double env = Math.Min(1.0, t / 0.012) * Math.Exp(-t / 0.55);
          if (t > 0.1 && env < 0.0005) break; // (faded out)
          double f = notes[k];
          double v = Math.Sin(2 * Math.PI * f * t)
            + 0.28 * Math.Sin(2 * Math.PI * f * 2 * t) * Math.Exp(-t / 0.25) // a little brightness that goes first
            + 0.08 * Math.Sin(2 * Math.PI * f * 3 * t) * Math.Exp(-t / 0.12);
          mix[i] += v * env;
        }
      }
      // quiet: well under full volume even where the notes overlap
      double peak = 0;
      foreach (double x in mix) peak = Math.Max(peak, Math.Abs(x));
      double gain = peak > 0 ? 0.2 / peak : 0;
      MemoryStream ms = new MemoryStream();
      using (BinaryWriter w = new BinaryWriter(ms)) {
        int bytes = count * 2;
        w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + bytes); w.Write(Encoding.ASCII.GetBytes("WAVE"));
        w.Write(Encoding.ASCII.GetBytes("fmt ")); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
        w.Write(Encoding.ASCII.GetBytes("data")); w.Write(bytes);
        foreach (double y in mix) w.Write((short)Math.Round(y * gain * 32767));
      }
      return ms.ToArray();
    }

    static readonly object gate = new object();
    static bool playing = false;
    static int left = 0; // rings still to go

    public static void Play(int times) {
      lock (gate) {
        if (wav == null) wav = Make();
        left = Math.Max(1, Math.Min(30, times));
        if (playing) return; // already ringing: it just goes on longer
        playing = true;
      }
      Thread t = new Thread(() => {
        try {
          using (System.Media.SoundPlayer p = new System.Media.SoundPlayer(new MemoryStream(wav))) {
            p.Load();
            while (true) {
              lock (gate) {
                if (left <= 0) { playing = false; return; }
                left--;
              }
              p.PlaySync();
            }
          }
        } catch (Exception e) {
          lock (gate) playing = false;
          Pulse.Say("LOG:timer chime failed: " + e.Message);
        }
      });
      t.IsBackground = true;
      t.Start();
    }
    public static void Stop() { lock (gate) left = 0; }
  }

  /* ---------- clipboard history (for the search) ----------
     Keeps what you copy (text, pictures, copied files) so the search can
     list it and put any of it back. Only on this PC, scrambled with your
     Windows account's key (DPAPI), so another account can't read it.
     Things password managers mark as private, and anything an app asks
     Windows to keep out of clipboard history, are never kept. */
  public static class ClipHistory {
    [DllImport("user32.dll", SetLastError = true)] static extern bool AddClipboardFormatListener(IntPtr h);
    [DllImport("user32.dll")] static extern bool RemoveClipboardFormatListener(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint fmt);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr h);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint fmt);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int n);

    class Item {
      public long Id;
      public string Kind;   // text | image | files
      public string Text;   // the text, or the copied files one per line
      public long At;       // when (ms since 1970)
      public bool Pinned;
      public string App = "";
      public int W, H;      // pictures
      public string Hash = "";
    }

    static readonly object gate = new object();
    static List<Item> items = new List<Item>();
    static bool on = false, loaded = false;
    static int max = 50;
    static long nextId = 1;
    // the clipboard change we make ourselves (putting an item back)
    static volatile int ownAt = 0;
    static long ownId = 0;
    static Listener listener;
    static Thread thread;
    static string dir;

    const int MaxText = 500000;           // longer text isn't kept
    const long MaxPixels = 40000000;      // nor pictures bigger than this

    static string Dir() {
      if (dir == null) dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RetroBar\\clipboard");
      return dir;
    }
    static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }

    static byte[] Protect(byte[] b) {
      return System.Security.Cryptography.ProtectedData.Protect(b, Encoding.UTF8.GetBytes("pane-killer-clip"), System.Security.Cryptography.DataProtectionScope.CurrentUser);
    }
    static byte[] Unprotect(byte[] b) {
      return System.Security.Cryptography.ProtectedData.Unprotect(b, Encoding.UTF8.GetBytes("pane-killer-clip"), System.Security.Cryptography.DataProtectionScope.CurrentUser);
    }

    /* ---- saved list ---- */
    static void Load() {
      if (loaded) return;
      loaded = true;
      try {
        string f = Path.Combine(Dir(), "history.dat");
        if (!File.Exists(f)) return;
        byte[] raw = Unprotect(File.ReadAllBytes(f));
        using (BinaryReader r = new BinaryReader(new MemoryStream(raw), Encoding.UTF8)) {
          int ver = r.ReadInt32();
          if (ver != 1) return;
          int n = r.ReadInt32();
          List<Item> list = new List<Item>();
          for (int i = 0; i < n; i++) {
            Item it = new Item();
            it.Id = r.ReadInt64(); it.Kind = r.ReadString(); it.Text = r.ReadString(); it.At = r.ReadInt64();
            it.Pinned = r.ReadBoolean(); it.App = r.ReadString(); it.W = r.ReadInt32(); it.H = r.ReadInt32(); it.Hash = r.ReadString();
            if (it.Kind == "image" && !File.Exists(ImagePath(it.Id))) continue;
            list.Add(it);
            if (it.Id >= nextId) nextId = it.Id + 1;
          }
          items = list;
        }
      } catch (Exception e) { Pulse.Say("LOG:clipboard history: couldn't read the saved list (" + e.GetType().Name + "), starting fresh"); }
    }

    static int saveQueued = 0;
    static void SaveSoon() {
      if (Interlocked.Exchange(ref saveQueued, 1) == 1) return;
      ThreadPool.QueueUserWorkItem(_ => {
        Thread.Sleep(400);
        Interlocked.Exchange(ref saveQueued, 0);
        Save();
      });
    }
    static void Save() {
      try {
        byte[] data;
        HashSet<long> keep = new HashSet<long>();
        lock (gate) {
          MemoryStream ms = new MemoryStream();
          using (BinaryWriter w = new BinaryWriter(ms, Encoding.UTF8)) {
            w.Write(1); w.Write(items.Count);
            foreach (Item it in items) {
              w.Write(it.Id); w.Write(it.Kind); w.Write(it.Text ?? ""); w.Write(it.At); w.Write(it.Pinned);
              w.Write(it.App ?? ""); w.Write(it.W); w.Write(it.H); w.Write(it.Hash ?? "");
              keep.Add(it.Id);
            }
          }
          data = ms.ToArray();
        }
        Directory.CreateDirectory(Dir());
        string f = Path.Combine(Dir(), "history.dat"), tmp = f + ".tmp";
        File.WriteAllBytes(tmp, Protect(data));
        if (File.Exists(f)) File.Replace(tmp, f, null); else File.Move(tmp, f);
        // pictures that left the list
        foreach (string p in Directory.GetFiles(Dir(), "*.img")) {
          long id;
          if (!long.TryParse(Path.GetFileNameWithoutExtension(p), out id) || !keep.Contains(id)) { try { File.Delete(p); } catch (Exception) { } }
        }
      } catch (Exception e) { Pulse.Say("LOG:clipboard history: couldn't save (" + e.GetType().Name + ": " + e.Message + ")"); }
    }
    static string ImagePath(long id) { return Path.Combine(Dir(), id + ".img"); }

    /* ---- on / off ---- */
    public static void Config(bool want, int keep) {
      lock (gate) {
        max = Math.Max(5, Math.Min(200, keep <= 0 ? 50 : keep));
        Load();
        Trim();
        if (want == on) return;
        on = want;
      }
      if (want) StartListening(); else StopListening();
      SaveSoon();
    }

    static void StartListening() {
      if (thread != null) return;
      ManualResetEvent ready = new ManualResetEvent(false);
      thread = new Thread(() => {
        try {
          listener = new Listener();
          if (!AddClipboardFormatListener(listener.Handle))
            Pulse.Say("LOG:clipboard history: Windows wouldn't report clipboard changes (error " + Marshal.GetLastWin32Error() + ")");
        } catch (Exception e) { Pulse.Say("LOG:clipboard history: couldn't start (" + e.Message + ")"); }
        ready.Set();
        System.Windows.Forms.Application.Run();
      });
      thread.SetApartmentState(ApartmentState.STA);
      thread.IsBackground = true;
      thread.Start();
      ready.WaitOne(3000);
    }
    static void StopListening() {
      Listener l = listener;
      if (l == null) return;
      try {
        l.Invoke(() => {
          RemoveClipboardFormatListener(l.Handle);
          l.DestroyHandle();
          System.Windows.Forms.Application.ExitThread();
        });
      } catch (Exception) { }
      listener = null;
      thread = null;
    }

    class Listener : System.Windows.Forms.NativeWindow {
      readonly System.Windows.Forms.Control invoker = new System.Windows.Forms.Control();
      public Listener() {
        System.Windows.Forms.CreateParams cp = new System.Windows.Forms.CreateParams();
        cp.Parent = new IntPtr(-3); // HWND_MESSAGE: an invisible, message-only window
        CreateHandle(cp);
        IntPtr unused = invoker.Handle;
      }
      public void Invoke(Action a) { invoker.Invoke(a); }
      protected override void WndProc(ref System.Windows.Forms.Message m) {
        if (m.Msg == 0x031D) { // WM_CLIPBOARDUPDATE
          try { Changed(); } catch (Exception e) { Pulse.Say("LOG:clipboard history: " + e.GetType().Name + ": " + e.Message); }
        }
        base.WndProc(ref m);
      }
    }

    // apps ask Windows to keep some copies private (password managers do)
    static bool Private() {
      if (IsClipboardFormatAvailable(RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"))) return true;
      if (IsClipboardFormatAvailable(RegisterClipboardFormat("Clipboard Viewer Ignore"))) return true;
      uint can = RegisterClipboardFormat("CanIncludeInClipboardHistory");
      if (IsClipboardFormatAvailable(can) && OpenClipboard(IntPtr.Zero)) {
        try {
          IntPtr h = GetClipboardData(can);
          if (h != IntPtr.Zero && (ulong)GlobalSize(h) >= 4) {
            IntPtr p = GlobalLock(h);
            try { if (p != IntPtr.Zero && Marshal.ReadInt32(p) == 0) return true; } finally { GlobalUnlock(h); }
          }
        } finally { CloseClipboard(); }
      }
      return false;
    }

    static string OwnerApp() {
      try {
        IntPtr o = GetClipboardOwner();
        if (o == IntPtr.Zero) o = GetForegroundWindow();
        uint pid; GetWindowThreadProcessId(o, out pid);
        if (pid == 0) return "";
        using (Process p = Process.GetProcessById((int)pid)) {
          try { string d = p.MainModule.FileVersionInfo.FileDescription; if (!string.IsNullOrEmpty(d)) return d.Trim(); } catch (Exception) { }
          return p.ProcessName;
        }
      } catch (Exception) { return ""; }
    }

    static System.Windows.Forms.IDataObject Grab() {
      for (int i = 0; i < 5; i++) {
        try { return System.Windows.Forms.Clipboard.GetDataObject(); } catch (Exception) { Thread.Sleep(60); } // someone else has it open
      }
      return null;
    }

    static void Changed() {
      if (ownId != 0 && Environment.TickCount - ownAt < 1500) {
        // what we just put back: it moves to the top instead
        lock (gate) {
          Item it = items.Find(x => x.Id == ownId);
          if (it != null) { items.Remove(it); it.At = NowMs(); items.Insert(0, it); }
        }
        ownId = 0;
        Pulse.Say("CLIP");
        SaveSoon();
        return;
      }
      if (!on || Private()) return;
      System.Windows.Forms.IDataObject d = Grab();
      if (d == null) return;
      Item n = new Item();
      n.At = NowMs();
      if (d.GetDataPresent(System.Windows.Forms.DataFormats.FileDrop)) {
        string[] files = d.GetData(System.Windows.Forms.DataFormats.FileDrop) as string[];
        if (files == null || files.Length == 0) return;
        n.Kind = "files"; n.Text = string.Join("\n", files);
      } else if (d.GetDataPresent(System.Windows.Forms.DataFormats.UnicodeText)) {
        string t = d.GetData(System.Windows.Forms.DataFormats.UnicodeText) as string;
        if (string.IsNullOrEmpty(t) || t.Trim().Length == 0) return;
        if (t.Length > MaxText) { Pulse.Say("LOG:clipboard history: skipped a very long copy (" + t.Length + " characters)"); return; }
        n.Kind = "text"; n.Text = t;
      } else if (d.GetDataPresent(System.Windows.Forms.DataFormats.Bitmap)) {
        Image img = null;
        try { img = System.Windows.Forms.Clipboard.GetImage(); } catch (Exception) { }
        if (img == null) return;
        using (img) {
          if ((long)img.Width * img.Height > MaxPixels) { Pulse.Say("LOG:clipboard history: skipped a huge picture"); return; }
          byte[] png;
          using (MemoryStream ms = new MemoryStream()) { img.Save(ms, System.Drawing.Imaging.ImageFormat.Png); png = ms.ToArray(); }
          n.Kind = "image"; n.W = img.Width; n.H = img.Height; n.Text = "";
          using (System.Security.Cryptography.SHA1 sha = System.Security.Cryptography.SHA1.Create()) n.Hash = Convert.ToBase64String(sha.ComputeHash(png));
          lock (gate) {
            Item same = items.Find(x => x.Kind == "image" && x.Hash == n.Hash);
            if (same != null) { items.Remove(same); same.At = n.At; items.Insert(0, same); Pulse.Say("CLIP"); SaveSoon(); return; }
            n.Id = nextId++;
          }
          Directory.CreateDirectory(Dir());
          File.WriteAllBytes(ImagePath(n.Id), Protect(png));
        }
      } else return;
      n.App = OwnerApp();
      lock (gate) {
        if (n.Kind != "image") {
          Item same = items.Find(x => x.Kind == n.Kind && x.Text == n.Text);
          if (same != null) { items.Remove(same); same.At = n.At; same.App = n.App; items.Insert(0, same); n = null; }
          else n.Id = nextId++;
        }
        if (n != null) items.Insert(0, n);
        Trim();
      }
      Pulse.Say("CLIP");
      SaveSoon();
    }

    // keep the newest `max` (pinned ones don't count and always stay)
    static void Trim() {
      int kept = 0;
      for (int i = 0; i < items.Count; i++) {
        if (items[i].Pinned) continue;
        if (++kept > max) { items.RemoveAt(i); i--; }
      }
    }

    static string Thumb(Item it) {
      try {
        byte[] png = Unprotect(File.ReadAllBytes(ImagePath(it.Id)));
        using (Image img = Image.FromStream(new MemoryStream(png))) {
          double k = Math.Min(1.0, Math.Min(320.0 / img.Width, 180.0 / img.Height));
          int w = Math.Max(1, (int)(img.Width * k)), h = Math.Max(1, (int)(img.Height * k));
          using (Bitmap b = new Bitmap(w, h)) {
            using (Graphics g = Graphics.FromImage(b)) {
              g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
              g.DrawImage(img, 0, 0, w, h);
            }
            using (MemoryStream ms = new MemoryStream()) {
              b.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
              return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
            }
          }
        }
      } catch (Exception) { return null; }
    }
    static readonly Dictionary<long, string> thumbs = new Dictionary<long, string>();

    static string List() {
      List<Item> copy;
      lock (gate) { Load(); copy = new List<Item>(items); }
      StringBuilder sb = new StringBuilder("{\"on\":" + (on ? "true" : "false") + ",\"items\":[");
      bool first = true;
      foreach (Item it in copy) {
        if (!first) sb.Append(','); first = false;
        string t = it.Text ?? "";
        sb.Append("{\"id\":").Append(it.Id).Append(",\"kind\":").Append(Json.Q(it.Kind))
          .Append(",\"text\":").Append(Json.Q(t.Length > 3000 ? t.Substring(0, 3000) : t))
          .Append(",\"len\":").Append(t.Length)
          .Append(",\"at\":").Append(it.At).Append(",\"pinned\":").Append(it.Pinned ? "true" : "false")
          .Append(",\"app\":").Append(Json.Q(it.App ?? ""));
        if (it.Kind == "image") {
          string th;
          lock (thumbs) { if (!thumbs.TryGetValue(it.Id, out th)) { th = Thumb(it); if (th != null) thumbs[it.Id] = th; } }
          sb.Append(",\"w\":").Append(it.W).Append(",\"h\":").Append(it.H).Append(",\"thumb\":").Append(Json.Q(th));
        }
        sb.Append('}');
      }
      return sb.Append("]}").ToString();
    }

    /* put an item back on the clipboard (and paste it into the app you
       were in, once the search has stepped aside) */
    static bool Use(long id, bool paste) {
      Item it;
      lock (gate) it = items.Find(x => x.Id == id);
      if (it == null) return false;
      bool ok = false;
      ownId = it.Id;
      ownAt = Environment.TickCount;
      UiThread.Invoke(() => {
        try {
          if (it.Kind == "text") System.Windows.Forms.Clipboard.SetText(it.Text);
          else if (it.Kind == "files") {
            System.Collections.Specialized.StringCollection sc = new System.Collections.Specialized.StringCollection();
            foreach (string f in it.Text.Split('\n')) if (f.Length > 0) sc.Add(f);
            System.Windows.Forms.Clipboard.SetFileDropList(sc);
          } else {
            byte[] png = Unprotect(File.ReadAllBytes(ImagePath(it.Id)));
            using (Image img = Image.FromStream(new MemoryStream(png))) System.Windows.Forms.Clipboard.SetImage(img);
          }
          ok = true;
        } catch (Exception e) { ownId = 0; Pulse.Say("LOG:clipboard history: couldn't put it back (" + e.GetType().Name + ")"); }
      });
      if (!on) { // not listening: move it up here
        lock (gate) { items.Remove(it); it.At = NowMs(); items.Insert(0, it); }
        SaveSoon();
      }
      if (ok && paste) ThreadPool.QueueUserWorkItem(_ => PasteWhenAway());
      return ok;
    }

    // wait for the search to hand the keyboard back, then Ctrl+V
    static void PasteWhenAway() {
      uint self = (uint)Process.GetCurrentProcess().Id;
      long until = Environment.TickCount + 2000;
      while (Environment.TickCount < until) {
        IntPtr fg = GetForegroundWindow();
        uint pid = 0;
        if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out pid);
        string name = "";
        try { using (Process p = Process.GetProcessById((int)pid)) name = p.ProcessName.ToLowerInvariant(); } catch (Exception) { }
        bool keysUp = (GetAsyncKeyState(0x0D) & 0x8000) == 0 && (GetAsyncKeyState(0x10) & 0x8000) == 0 && (GetAsyncKeyState(0x5B) & 0x8000) == 0;
        if (fg != IntPtr.Zero && pid != self && name != "zebar" && keysUp) {
          // nothing was open (the desktop or the taskbar): just leave it on
          // the clipboard (Ctrl+V there would drop copied files on the desktop)
          StringBuilder cls = new StringBuilder(64);
          GetClassName(fg, cls, 64);
          string c = cls.ToString();
          if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return;
          Thread.Sleep(60);
          keybd_event(0x11, 0, 0, UIntPtr.Zero);   // Ctrl
          keybd_event(0x56, 0, 0, UIntPtr.Zero);   // V
          keybd_event(0x56, 0, 2, UIntPtr.Zero);
          keybd_event(0x11, 0, 2, UIntPtr.Zero);
          return;
        }
        Thread.Sleep(40);
      }
      Pulse.Say("LOG:clipboard history: nothing to paste into (it's on the clipboard)");
    }

    public static string Handle(string body) {
      Match om = Regex.Match(body, "\"op\":\"([a-z]+)\"");
      string op = om.Success ? om.Groups[1].Value : "";
      Match im = Regex.Match(body, "\"id\":(\\d+)");
      long id = im.Success ? long.Parse(im.Groups[1].Value, CultureInfo.InvariantCulture) : 0;
      if (op == "config") {
        int keep = 0;
        Match km = Regex.Match(body, "\"max\":(\\d+)");
        if (km.Success) int.TryParse(km.Groups[1].Value, out keep);
        Config(body.Contains("\"on\":true"), keep);
        return "{\"ok\":true}";
      }
      if (op == "list") return List();
      if (op == "use") return Use(id, body.Contains("\"paste\":true")) ? "{\"ok\":true}" : "{\"ok\":false}";
      if (op == "pin") {
        lock (gate) { Item it = items.Find(x => x.Id == id); if (it != null) it.Pinned = body.Contains("\"pinned\":true"); Trim(); }
        SaveSoon();
        return "{\"ok\":true}";
      }
      if (op == "remove") {
        lock (gate) items.RemoveAll(x => x.Id == id);
        lock (thumbs) thumbs.Remove(id);
        SaveSoon();
        return "{\"ok\":true}";
      }
      if (op == "clear") {
        // pinned ones stay
        lock (gate) { Load(); items.RemoveAll(x => !x.Pinned); }
        SaveSoon();
        return "{\"ok\":true}";
      }
      return "{\"ok\":false,\"error\":\"unknown\"}";
    }
  }

  /* ---------- is a game in front? ----------
     Full-screen Direct3D, or a window covering its whole screen that
     belongs to something game-like (loads a game controller / game
     runtime library, or lives in a game library folder). Browsers and
     video players are never games, so full-screen video keeps the pill. */
  public static class Game {
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetStyle(IntPtr h, int index);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    const int GWL_STYLE = -16, WS_CAPTION = 0x00C00000;

    static readonly HashSet<string> notGames = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      "msedge", "chrome", "firefox", "brave", "opera", "opera_gx", "vivaldi", "arc", "librewolf", "waterfox", "iexplore",
      "vlc", "mpc-hc", "mpc-hc64", "mpc-be", "mpc-be64", "potplayer", "potplayermini", "potplayermini64", "mpv", "kmplayer",
      "wmplayer", "video.ui", "microsoft.media.player", "applicationframehost", "explorer", "zebar", "powerpnt", "winword",
      "excel", "acrord32", "acrobat", "photos", "microsoft.photos", "obs64", "obs32", "wallpaper32", "wallpaper64",
      "lively", "resolve", "adobe premiere pro", "afterfx", "code", "devenv", "spotify", "discord", "steamwebhelper",
      "netflix", "plex", "searchhost", "startmenuexperiencehost", "shellexperiencehost", "lockapp", "textinputhost",
      "screenclippinghost", "snippingtool", "taskmgr", "mmc", "ghelper", "powershell", "windowsterminal", "cmd"
    };
    static readonly string[] gameDirs = {
      "\\steamapps\\common\\", "\\epic games\\", "\\riot games\\", "\\xboxgames\\", "\\gog galaxy\\games\\", "\\gog games\\",
      "\\ea games\\", "\\electronic arts\\", "\\ubisoft game launcher\\games\\", "\\battle.net\\", "\\blizzard\\",
      "\\rockstar games\\", "\\minecraft", "\\games\\", "\\escapefromtarkov", "\\beamng",
      "\\steamlibrary\\", "\\origin games\\", "\\ea app\\", "\\ubisoft\\", "\\itch\\apps\\", "\\heroic\\",
      "\\amazon games\\", "\\modifiablewindowsapps\\", "\\automobilista", "\\assetto"
    };
    static readonly string[] gameDlls = {
      "xinput1_3.dll", "xinput1_4.dll", "xinput9_1_0.dll", "steam_api.dll", "steam_api64.dll", "gameoverlayrenderer64.dll",
      "gameoverlayrenderer.dll", "unityplayer.dll", "eossdk-win64-shipping.dll", "d3d9.dll", "vulkan-1.dll", "nvapi64.dll",
      "amd_ags_x64.dll", "galaxy64.dll", "fmod.dll", "fmodstudio.dll", "physx3_x64.dll", "openal32.dll", "sdl2.dll", "glfw3.dll"
    };

    // drawn with Direct3D / OpenGL: a window like that covering its whole
    // screen is a game (browsers, players and the rest are in notGames)
    static readonly string[] drawDlls = { "d3d11.dll", "d3d12.dll", "dxgi.dll", "opengl32.dll", "d3d10.dll", "dinput8.dll", "xaudio2_9.dll" };

    /* The games Windows itself has noticed on this PC (Game Bar / Game Mode
       keep a list, with each game's program). Read now and then. */
    static HashSet<string> knownGames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    static long knownAt = -600000;
    static void ReadKnownGames(long now) {
      if (now - knownAt < 300000) return;
      knownAt = now;
      HashSet<string> found = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      try {
        using (Microsoft.Win32.RegistryKey root = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"System\GameConfigStore\Children")) {
          if (root != null)
            foreach (string sub in root.GetSubKeyNames())
              using (Microsoft.Win32.RegistryKey k = root.OpenSubKey(sub)) {
                string exe = k == null ? null : k.GetValue("MatchedExeFullPath") as string;
                if (!string.IsNullOrEmpty(exe)) found.Add(exe.Trim());
              }
        }
      } catch (Exception) { }
      knownGames = found;
    }
    public static string LastName { get { return lastName; } }

    static readonly uint selfPid = (uint)Process.GetCurrentProcess().Id;
    static uint lastPid = 0;
    static int lastVerdict = 0;   // 1 game-like, 0 not, -1 couldn't look
    static long lastLook = 0;
    static string lastName = "", lastPath = "";

    static bool lastDraws = false; // draws with Direct3D / OpenGL
    // 1 game-like, 0 not, -1 couldn't look (protected by anti-cheat)
    static int LooksLikeGame(uint pid, out string name, out string path, out bool draws) {
      long now = Environment.TickCount & 0x7fffffffL;
      if (pid == lastPid && (lastVerdict == 1 || now - lastLook < 8000)) { name = lastName; path = lastPath; draws = lastDraws; return lastVerdict; }
      lastPid = pid; lastLook = now;
      ReadKnownGames(now);
      string full = Win.PathOf(pid) ?? "";
      path = full.ToLowerInvariant();
      name = path.Length > 0 ? Path.GetFileNameWithoutExtension(path) : "";
      draws = false;
      int verdict = 0;
      if (name.Length > 0 && notGames.Contains(name)) { lastVerdict = 0; lastName = name; lastPath = path; lastDraws = false; return 0; }
      if (full.Length > 0 && knownGames.Contains(full)) verdict = 1; // Windows knows it's a game
      if (verdict == 0) foreach (string d in gameDirs) if (path.IndexOf(d) >= 0) { verdict = 1; break; }
      try {
        using (Process p = Process.GetProcessById((int)pid)) {
          if (name.Length == 0) name = p.ProcessName.ToLowerInvariant();
          foreach (ProcessModule m in p.Modules) {
            string mn = (m.ModuleName ?? "").ToLowerInvariant();
            if (Array.IndexOf(gameDlls, mn) >= 0) verdict = 1;
            if (Array.IndexOf(drawDlls, mn) >= 0) draws = true;
            if (verdict == 1 && draws) break;
          }
        }
      } catch (Exception) { if (verdict == 0) verdict = -1; } // protected (anti-cheat) or gone
      lastVerdict = verdict; lastName = name; lastPath = path; lastDraws = draws;
      return verdict;
    }

    public static bool Check() {
      IntPtr fg = GetForegroundWindow();
      if (fg == IntPtr.Zero) return false;
      StringBuilder cls = new StringBuilder(64);
      GetClassName(fg, cls, 64);
      string c = cls.ToString();
      if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return false;
      uint pid;
      GetWindowThreadProcessId(fg, out pid);
      if (pid == 0 || pid == selfPid) return false;
      string name, path;
      bool draws;
      int verdict = LooksLikeGame(pid, out name, out path, out draws);
      if (notGames.Contains(name)) return false;
      int state;
      if (SHQueryUserNotificationState(out state) == 0 && state == 3) return true; // exclusive full-screen D3D
      RECT r;
      if (!GetWindowRect(fg, out r)) return false;
      System.Drawing.Rectangle s = System.Windows.Forms.Screen.FromHandle(fg).Bounds;
      bool full = r.L <= s.Left && r.T <= s.Top && r.R >= s.Right && r.B >= s.Bottom;
      if (full) {
        if (verdict == 1) return true;
        // protected or drawn with Direct3D: only when it's a bare full-screen
        // window (borderless), not an ordinary maximized app; with the
        // taskbar hidden, a maximized window covers the whole screen too
        bool bare = (GetStyle(fg, GWL_STYLE) & WS_CAPTION) != WS_CAPTION && !IsZoomed(fg);
        return bare && (verdict == -1 || draws);
      }
      // a big game window that isn't quite full-screen
      if (verdict == 1) {
        long area = (long)Math.Max(0, r.R - r.L) * Math.Max(0, r.B - r.T);
        long sArea = (long)s.Width * s.Height;
        if (area * 10 >= sArea * 8) return true;
      }
      return false;
    }
  }

  /* ---------- system stats for the stats menu ----------
     Only read while that menu is open. Temperatures come from the ASUS
     ACPI driver (what G-Helper uses), GPU usage from Windows' GPU
     counters, which don't wake a sleeping graphics card. */
  [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDxgiFactory1 {
    void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
    void EnumAdapters(); void MakeWindowAssociation(); void GetWindowAssociation(); void CreateSwapChain(); void CreateSoftwareAdapter();
    [PreserveSig] int EnumAdapters1(int index, out IDxgiAdapter1 adapter);
  }

  [ComImport, Guid("29038f61-3839-4626-91fd-086879011a05"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDxgiAdapter1 {
    void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
    void EnumOutputs(); void GetDesc(); void CheckInterfaceSupport();
    [PreserveSig] int GetDesc1(out DxgiAdapterDesc1 desc);
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct DxgiAdapterDesc1 {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
    public uint VendorId; public uint DeviceId; public uint SubSysId; public uint Revision;
    public UIntPtr DedicatedVideoMemory; public UIntPtr DedicatedSystemMemory; public UIntPtr SharedSystemMemory;
    public uint LuidLow; public int LuidHigh; public uint Flags;
  }

  public static class Stats {
    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object factory);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sec, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(IntPtr h, uint code, byte[] inBuf, int inLen, byte[] outBuf, int outLen, ref int returned, IntPtr overlapped);

    class Gpu { public string Name; public string Luid; public bool Integrated; public bool Nvidia; }
    static List<Gpu> gpus;
    static long gpusAt = 0;
    static Dictionary<string, CounterSample> prev = new Dictionary<string, CounterSample>();
    static PerformanceCounterCategory engines;
    static IntPtr atk = IntPtr.Zero;
    static bool atkTried = false;

    static long Now() { return Environment.TickCount & 0x7fffffffL; }

    static List<Gpu> Gpus() {
      if (gpus != null && Now() - gpusAt < 120000) return gpus;
      List<Gpu> list = new List<Gpu>();
      try {
        Guid iid = typeof(IDxgiFactory1).GUID;
        object fo;
        if (CreateDXGIFactory1(ref iid, out fo) == 0) {
          IDxgiFactory1 f = (IDxgiFactory1)fo;
          HashSet<string> seen = new HashSet<string>();
          for (int i = 0; i < 8; i++) {
            IDxgiAdapter1 a;
            if (f.EnumAdapters1(i, out a) != 0 || a == null) break;
            DxgiAdapterDesc1 d;
            if (a.GetDesc1(out d) != 0) continue;
            if ((d.Flags & 2) != 0 || d.VendorId == 0x1414) continue; // software / Microsoft Basic Render
            string luid = string.Format("0x{0:X8}_0x{1:X8}", d.LuidHigh, d.LuidLow);
            if (!seen.Add(luid)) continue;
            Gpu g = new Gpu();
            g.Name = (d.Description ?? "").Trim();
            g.Luid = luid;
            g.Nvidia = d.VendorId == 0x10DE;
            g.Integrated = !g.Nvidia && (ulong)d.DedicatedVideoMemory < 1100UL * 1024 * 1024;
            list.Add(g);
          }
        }
      } catch (Exception) { }
      gpus = list; gpusAt = Now();
      return list;
    }

    // per-adapter usage (0-100): the busiest engine type, like Task Manager
    static Dictionary<string, double> GpuUsage() {
      Dictionary<string, double> perEngine = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
      Dictionary<string, double> result = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
      try {
        if (engines == null) engines = new PerformanceCounterCategory("GPU Engine");
        InstanceDataCollectionCollection all = engines.ReadCategory();
        InstanceDataCollection util = all["Utilization Percentage"];
        if (util == null) return result;
        Dictionary<string, CounterSample> next = new Dictionary<string, CounterSample>();
        foreach (InstanceData inst in util.Values) {
          string n = inst.InstanceName;
          next[n] = inst.Sample;
          CounterSample old;
          if (!prev.TryGetValue(n, out old)) continue;
          float v;
          try { v = CounterSample.Calculate(old, inst.Sample); } catch (Exception) { continue; }
          if (v <= 0 || float.IsNaN(v)) continue;
          int li = n.IndexOf("luid_", StringComparison.OrdinalIgnoreCase);
          int pi = n.IndexOf("_phys", StringComparison.OrdinalIgnoreCase);
          int ei = n.IndexOf("engtype_", StringComparison.OrdinalIgnoreCase);
          if (li < 0 || pi < li || ei < 0) continue;
          string key = n.Substring(li + 5, pi - li - 5) + "|" + n.Substring(ei + 8);
          double cur;
          perEngine.TryGetValue(key, out cur);
          perEngine[key] = cur + v;
        }
        prev = next;
        foreach (KeyValuePair<string, double> kv in perEngine) {
          string luid = kv.Key.Substring(0, kv.Key.IndexOf('|'));
          double cur;
          result.TryGetValue(luid, out cur);
          result[luid] = Math.Min(100, Math.Max(cur, kv.Value));
        }
      } catch (Exception) { }
      return result;
    }

    static int Atk(uint id) {
      try {
        if (!atkTried) {
          atkTried = true;
          IntPtr h = CreateFile("\\\\.\\ATKACPI", 0xC0000000, 3, IntPtr.Zero, 3, 0x80, IntPtr.Zero);
          if (h != IntPtr.Zero && h != new IntPtr(-1)) atk = h;
        }
        if (atk == IntPtr.Zero) return -1;
        byte[] args = new byte[8];
        BitConverter.GetBytes(id).CopyTo(args, 0);
        byte[] buf = new byte[16];
        BitConverter.GetBytes(0x53545344u).CopyTo(buf, 0); // DSTS
        BitConverter.GetBytes((uint)args.Length).CopyTo(buf, 4);
        Array.Copy(args, 0, buf, 8, args.Length);
        byte[] outBuf = new byte[16];
        int got = 0;
        if (!DeviceIoControl(atk, 0x0022240C, buf, buf.Length, outBuf, outBuf.Length, ref got, IntPtr.Zero)) return -1;
        int v = BitConverter.ToInt32(outBuf, 0) - 65536;
        return v > 0 && v < 125 ? v : -1;
      } catch (Exception) { return -1; }
    }

    static int ThermalZone() {
      try {
        PerformanceCounterCategory cat = new PerformanceCounterCategory("Thermal Zone Information");
        InstanceDataCollection t = cat.ReadCategory()["Temperature"];
        double best = -1;
        foreach (InstanceData inst in t.Values) {
          double c = inst.RawValue - 273.15;
          if (c > best && c < 125) best = c;
        }
        return best > 0 ? (int)Math.Round(best) : -1;
      } catch (Exception) { return -1; }
    }

    public static string Read() {
      int cpuTemp = Atk(0x00120094);
      if (cpuTemp < 0) cpuTemp = ThermalZone();
      int gpuTemp = Atk(0x00120097);
      Dictionary<string, double> use = GpuUsage();
      StringBuilder sb = new StringBuilder("{\"cpuTemp\":");
      sb.Append(cpuTemp < 0 ? "null" : cpuTemp.ToString(CultureInfo.InvariantCulture));
      sb.Append(",\"gpus\":[");
      bool first = true;
      foreach (Gpu g in Gpus()) {
        double u;
        use.TryGetValue(g.Luid, out u);
        if (!first) sb.Append(',');
        first = false;
        sb.Append("{\"name\":").Append(Json.Q(g.Name));
        sb.Append(",\"integrated\":").Append(g.Integrated ? "true" : "false");
        sb.Append(",\"usage\":").Append(Math.Round(u).ToString(CultureInfo.InvariantCulture));
        sb.Append(",\"temp\":");
        sb.Append(!g.Integrated && gpuTemp > 0 ? gpuTemp.ToString(CultureInfo.InvariantCulture) : "null");
        sb.Append('}');
      }
      sb.Append("]}");
      return sb.ToString();
    }
  }

  /* ---------- default sound output ----------
     The same switch the Windows sound settings use. */
  [ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")]
  class PolicyConfigCom { }

  [ComImport, Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicyConfig {
    void GetMixFormat(); void GetDeviceFormat(); void ResetDeviceFormat(); void SetDeviceFormat();
    void GetProcessingPeriod(); void SetProcessingPeriod(); void GetShareMode(); void SetShareMode();
    void GetPropertyValue(); void SetPropertyValue();
    [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string deviceId, int role);
  }

  public static class AudioOut {
    // all three roles (console, multimedia, communications), like Windows does
    public static bool SetDefault(string id) {
      if (string.IsNullOrEmpty(id)) return false;
      try {
        IPolicyConfig pc = (IPolicyConfig)new PolicyConfigCom();
        bool ok = true;
        for (int role = 0; role < 3; role++) ok &= pc.SetDefaultEndpoint(id, role) == 0;
        return ok;
      } catch (Exception) { return false; }
    }
  }

  /* ---------- background jobs (yt-dlp, ffmpeg, DaVinci import) ----------
     Starts a program without a window and keeps its output lines, so the
     search panel can ask how it's going without the helper waiting on it. */
  /* ---------- reading web pages for the Downloader ----------
     One ordinary request per search, the way any program asks for a page:
     Pixabay's official API (with your own free key) for its videos,
     Pixabay's search pages (the result list they publish for search
     engines, which holds only its own free-licence items), Freesound's
     official API (with your own free key) for sound effects, and
     MyInstants' search page (its sound buttons). If a site says no, that's
     the answer: the Downloader shows it and moves on. Runs on a side
     thread; the page asks every so often whether it's done. */
  public static class WebPages {
    class Item { public volatile bool Done; public int Status; public string Data; public string Error; public int At; }
    static readonly Dictionary<int, Item> items = new Dictionary<int, Item>();
    static readonly object lk = new object();
    static int next = 1;

    public static int Start(string url, string mode) {
      int id;
      Item it = new Item { At = Environment.TickCount };
      lock (lk) {
        id = next++;
        items[id] = it;
        // forget old answers nobody collected
        List<int> old = new List<int>();
        foreach (KeyValuePair<int, Item> kv in items) if (unchecked(Environment.TickCount - kv.Value.At) > 120000) old.Add(kv.Key);
        foreach (int k in old) items.Remove(k);
      }
      ThreadPool.QueueUserWorkItem(_ => {
        try { Fetch(it, url, mode); } catch (Exception e) { it.Error = e.Message; }
        it.Done = true;
      });
      return id;
    }

    public static string Poll(int id) {
      Item it;
      lock (lk) items.TryGetValue(id, out it);
      if (it == null) return "{\"done\":true,\"error\":\"gone\"}";
      if (!it.Done) return "{\"done\":false}";
      lock (lk) items.Remove(id);
      return "{\"done\":true,\"status\":" + it.Status + ",\"error\":" + Json.Q(it.Error) +
        ",\"data\":" + (string.IsNullOrEmpty(it.Data) ? "null" : it.Data) + "}";
    }

    static void Fetch(Item it, string url, string mode) {
      try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; } catch (Exception) { }
      HttpWebRequest r = (HttpWebRequest)WebRequest.Create(url);
      r.UserAgent = "PaneKiller/1.0 (Windows desktop search)";
      r.Accept = mode == "json" ? "application/json" : "text/html,application/xhtml+xml";
      r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
      r.Timeout = 15000;
      r.ReadWriteTimeout = 15000;
      HttpWebResponse resp;
      try {
        resp = (HttpWebResponse)r.GetResponse();
      } catch (WebException we) {
        resp = we.Response as HttpWebResponse;
        if (resp == null) { it.Error = we.Message; return; }
      }
      string body;
      using (resp) {
        it.Status = (int)resp.StatusCode;
        using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) body = sr.ReadToEnd();
      }
      if (it.Status != 200) { it.Error = "status " + it.Status; return; }
      if (mode == "json") {
        string t = body.TrimStart();
        if (t.StartsWith("{") || t.StartsWith("[")) it.Data = body;
      } else if (mode == "ldjson") it.Data = SearchList(body);
      else if (mode == "myinstants") it.Data = Instants(url, body);
      if (it.Data == null) it.Error = "unreadable";
    }

    // Pixabay: the search results list it publishes for search engines
    static string SearchList(string html) {
      foreach (Match m in Regex.Matches(html, "<script[^>]*application/ld\\+json[^>]*>([\\s\\S]*?)</script>", RegexOptions.IgnoreCase)) {
        string j = m.Groups[1].Value.Trim();
        if (j.Contains("SearchResultsPage")) return j;
      }
      return null;
    }

    // MyInstants: each sound button's name, colour and mp3
    static string Instants(string url, string html) {
      StringBuilder sb = new StringBuilder("[");
      int n = 0;
      string[] parts = Regex.Split(html, "<div class=\"instant\"");
      for (int i = 1; i < parts.Length && n < 80; i++) {
        string b = parts[i];
        Match mp3 = Regex.Match(b, "play\\('([^']+?\\.mp3)'");
        if (!mp3.Success) continue;
        Match link = Regex.Match(b, "<a[^>]+href=\"([^\"]+)\"[^>]*class=\"instant-link[^\"]*\"[^>]*>([\\s\\S]*?)</a>");
        Match color = Regex.Match(b, "background-color:\\s*(#[0-9A-Fa-f]{3,8})");
        string name = link.Success ? WebUtility.HtmlDecode(Regex.Replace(link.Groups[2].Value, "<[^>]+>", "")).Trim() : "";
        if (name.Length == 0) {
          Match t = Regex.Match(b, "title=\"Play ([^\"]+?) sound\"");
          name = t.Success ? WebUtility.HtmlDecode(t.Groups[1].Value) : Path.GetFileNameWithoutExtension(mp3.Groups[1].Value);
        }
        string page = link.Success ? link.Groups[1].Value : "";
        if (n++ > 0) sb.Append(',');
        sb.Append("{\"name\":" + Json.Q(name) + ",\"mp3\":" + Json.Q(Absolute(url, mp3.Groups[1].Value)) +
          ",\"page\":" + Json.Q(page.Length > 0 ? Absolute(url, page) : "") + ",\"color\":" + Json.Q(color.Success ? color.Groups[1].Value : "") + "}");
      }
      return sb.Append("]").ToString();
    }

    static string Absolute(string pageUrl, string href) {
      try { return new Uri(new Uri(pageUrl), WebUtility.HtmlDecode(href)).ToString(); } catch (Exception) { return href; }
    }
  }

  public static class Jobs {
    class Job {
      public Process P;
      public readonly List<string> Lines = new List<string>();
      public bool Done;
      public int Exit = -1;
      public long Touched;
    }
    static readonly Dictionary<int, Job> jobs = new Dictionary<int, Job>();
    static readonly object lk = new object();
    static int next = 1;

    static long Now() { return Environment.TickCount & 0x7fffffffL; }

    // quoting that survives Windows' command-line parsing
    public static string Quote(string a) {
      if (a == null) a = "";
      if (a.Length > 0 && a.IndexOfAny(new char[] { ' ', '\t', '"', '&', '|', '<', '>', '^' }) < 0) return a;
      StringBuilder sb = new StringBuilder("\"");
      int slashes = 0;
      foreach (char c in a) {
        if (c == '\\') { slashes++; continue; }
        if (c == '"') { sb.Append('\\', slashes * 2 + 1); sb.Append('"'); slashes = 0; continue; }
        sb.Append('\\', slashes); slashes = 0; sb.Append(c);
      }
      sb.Append('\\', slashes * 2);
      return sb.Append('"').ToString();
    }

    static void Add(Job j, string line) {
      if (line == null) return;
      lock (lk) {
        j.Lines.Add(line);
        if (j.Lines.Count > 6000) j.Lines.RemoveRange(0, 1000);
      }
    }

    // env: "NAME=value" lines
    public static int Start(string exe, string[] args, string env, string workDir) {
      Cleanup();
      ProcessStartInfo si = new ProcessStartInfo();
      si.FileName = exe;
      StringBuilder a = new StringBuilder();
      if (args != null) foreach (string x in args) { if (a.Length > 0) a.Append(' '); a.Append(Quote(x)); }
      si.Arguments = a.ToString();
      si.UseShellExecute = false;
      si.CreateNoWindow = true;
      si.RedirectStandardOutput = true;
      si.RedirectStandardError = true;
      si.StandardOutputEncoding = Encoding.UTF8;
      si.StandardErrorEncoding = Encoding.UTF8;
      si.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
      si.EnvironmentVariables["PYTHONUTF8"] = "1";
      if (!string.IsNullOrEmpty(env))
        foreach (string line in env.Split('\n')) {
          int eq = line.IndexOf('=');
          if (eq > 0) si.EnvironmentVariables[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim();
        }
      if (!string.IsNullOrEmpty(workDir) && Directory.Exists(workDir)) si.WorkingDirectory = workDir;
      Job j = new Job();
      j.Touched = Now();
      Process p = new Process();
      p.StartInfo = si;
      p.EnableRaisingEvents = true;
      p.OutputDataReceived += delegate (object o, DataReceivedEventArgs e) { Add(j, e.Data); };
      p.ErrorDataReceived += delegate (object o, DataReceivedEventArgs e) { if (e.Data != null) Add(j, "ERR:" + e.Data); };
      p.Exited += delegate (object o, EventArgs e) {
        // let the last lines arrive first
        try { p.WaitForExit(); } catch (Exception) { }
        lock (lk) { try { j.Exit = p.ExitCode; } catch (Exception) { } j.Done = true; }
      };
      j.P = p;
      int id;
      lock (lk) { id = next++; jobs[id] = j; }
      try {
        p.Start();
        p.BeginOutputReadLine();
        p.BeginErrorReadLine();
      } catch (Exception ex) {
        Add(j, "ERR:" + ex.Message);
        lock (lk) { j.Done = true; j.Exit = -2; }
      }
      return id;
    }

    // {"done":..,"exit":..,"next":N,"lines":[...]} with the lines from `from` on
    public static string Poll(int id, int from) {
      Job j;
      lock (lk) {
        if (!jobs.TryGetValue(id, out j)) return "{\"done\":true,\"exit\":-3,\"next\":0,\"lines\":[],\"gone\":true}";
        j.Touched = Now();
        StringBuilder sb = new StringBuilder("{\"done\":");
        sb.Append(j.Done ? "true" : "false").Append(",\"exit\":").Append(j.Exit);
        int start = Math.Max(0, Math.Min(from, j.Lines.Count));
        sb.Append(",\"next\":").Append(j.Lines.Count).Append(",\"lines\":[");
        for (int i = start; i < j.Lines.Count; i++) {
          if (i > start) sb.Append(',');
          sb.Append(Json.Q(j.Lines[i]));
        }
        return sb.Append("]}").ToString();
      }
    }

    public static void Kill(int id) {
      Job j;
      lock (lk) { if (!jobs.TryGetValue(id, out j)) return; }
      try {
        // the whole tree: yt-dlp starts ffmpeg
        Process k = new Process();
        k.StartInfo.FileName = "taskkill";
        k.StartInfo.Arguments = "/PID " + j.P.Id + " /T /F";
        k.StartInfo.CreateNoWindow = true;
        k.StartInfo.UseShellExecute = false;
        k.Start();
        k.WaitForExit(3000);
      } catch (Exception) { }
    }

    // forget finished jobs nobody has asked about for 10 minutes
    static void Cleanup() {
      lock (lk) {
        List<int> old = new List<int>();
        foreach (KeyValuePair<int, Job> kv in jobs)
          if (kv.Value.Done && Now() - kv.Value.Touched > 600000) old.Add(kv.Key);
        foreach (int id in old) jobs.Remove(id);
      }
    }
  }

  /* ---------- small Win32 bits the helper script uses ----------
     (were compiled on every start before; now they come with this DLL) */
  public static class Native {
    [DllImport("user32.dll", EntryPoint = "IsHungAppWindow")] static extern bool IsHungAppWindowRaw(IntPtr h);
    /* Windows has marked this window "Not responding" (its program hasn't
       handled its messages for about 5 seconds). */
    public static bool IsHung(IntPtr h) {
      try { return h != IntPtr.Zero && IsHungAppWindowRaw(h); } catch (Exception) { return false; }
    }
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessBasicInformation {
      public IntPtr Reserved1; public IntPtr PebBaseAddress; public IntPtr Reserved2a; public IntPtr Reserved2b;
      public IntPtr UniqueProcessId; public IntPtr InheritedFromUniqueProcessId;
    }
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr h, int cls, ref ProcessBasicInformation pbi, int len, out int ret);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetSystemMenu(IntPtr h, bool revert);
    [DllImport("user32.dll")] static extern int EnableMenuItem(IntPtr menu, uint id, uint flags);

    // Gray out SC_CLOSE in a widget window's system menu as a backup to
    // KeyHook so Alt+F4 / Close can't kill a Pane Killer widget.
    public static void DisableClose(IntPtr h) {
      if (h == IntPtr.Zero) return;
      try {
        IntPtr m = GetSystemMenu(h, false);
        if (m != IntPtr.Zero) EnableMenuItem(m, 0xF060, 0x0001); // SC_CLOSE, MF_BYCOMMAND | MF_GRAYED
      } catch (Exception) { }
    }

    // Keeps a widget window out of Alt+Tab (and Win+Tab): a "tool window".
    // Returns true if it had to change anything.
    public static bool MakeToolWindow(IntPtr h) {
      if (h == IntPtr.Zero) return false;
      long ex = GetWindowLongPtr(h, -20).ToInt64();
      const long TOOL = 0x80, APP = 0x40000;
      long want = (ex | TOOL) & ~APP;
      if (want == ex) return false;
      SetWindowLongPtr(h, -20, new IntPtr(want));
      // no move, no size, no z-order change, don't activate, apply the frame change
      SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0004 | 0x0010 | 0x0020);
      return true;
    }

    /* ---------- staying on top ----------
       Zebar makes the widgets "always on top", but other always-on-top
       windows (overlays, pinned apps, some games' launchers) can still end
       up above them. Every couple of seconds: if a real window of another
       app sits above the visible part of this widget, put the widget back
       on top. Menus, tooltips and Windows' own pop-ups are left alone, and
       nothing happens while a fullscreen app is in front. */
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
    [DllImport("user32.dll")] static extern int GetWindowRgnBox(IntPtr h, out Rect r);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [StructLayout(LayoutKind.Sequential)] struct MonInfo { public int Size; public Rect Mon; public Rect Work; public uint Flags; }
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MonInfo mi);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);

    /* The screen a widget window is on, read fresh from Windows (not from a
       cached list, which goes stale when screens are added, removed or
       rescaled): its area, its work area (minus the taskbar), its scaling
       (dpi, 96 = 100%) and whether it's the main screen. */
    public static bool MonitorOf(IntPtr h, out Rect mon, out Rect work, out int dpi, out bool primary) {
      MonInfo mi = new MonInfo();
      mi.Size = Marshal.SizeOf(typeof(MonInfo));
      mon = new Rect(); work = new Rect(); dpi = 96; primary = true;
      if (h == IntPtr.Zero || !GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return false;
      mon = mi.Mon; work = mi.Work; primary = (mi.Flags & 1) != 0;
      try { uint d = GetDpiForWindow(h); if (d >= 48) dpi = (int)d; } catch (Exception) { }
      return true;
    }
    public static string MonitorJson(IntPtr h) {
      Rect m, w; int dpi; bool primary;
      if (!MonitorOf(h, out m, out w, out dpi, out primary)) return null;
      return "{\"x\":" + m.L + ",\"y\":" + m.T + ",\"w\":" + (m.R - m.L) + ",\"h\":" + (m.B - m.T) +
        ",\"wx\":" + w.L + ",\"wy\":" + w.T + ",\"ww\":" + (w.R - w.L) + ",\"wh\":" + (w.B - w.T) +
        ",\"dpi\":" + dpi + ",\"primary\":" + (primary ? "true" : "false") + "}";
    }

    static readonly HashSet<string> leaveAlone = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      "#32768", "tooltips_class32", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow",
      "XamlExplorerHostIslandWindow", "ForegroundStaging", "MultitaskingViewFrame", "TaskListThumbnailWnd",
      "NotifyIconOverflowWindow", "TopLevelWindowForOverflowXamlIsland", "SysShadow", "Progman", "WorkerW",
      "Xaml_WindowedPopupClass", "Microsoft.UI.Content.PopupWindowSiteBridge", "DropDown", "ComboLBox"
    };
    static string ClassOf(IntPtr h) {
      StringBuilder sb = new StringBuilder(128);
      GetClassName(h, sb, sb.Capacity);
      return sb.ToString();
    }
    static bool Cloaked(IntPtr h) {
      int v;
      return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0;
    }

    public static bool FullscreenInFront() {
      IntPtr fg = GetForegroundWindow();
      if (fg == IntPtr.Zero) return false;
      string cls = ClassOf(fg);
      if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd") return false;
      Rect r;
      if (!GetWindowRect(fg, out r)) return false;
      MonInfo mi = new MonInfo();
      mi.Size = Marshal.SizeOf(typeof(MonInfo));
      if (!GetMonitorInfo(MonitorFromWindow(fg, 2), ref mi)) return false;
      return r.L <= mi.Mon.L && r.T <= mi.Mon.T && r.R >= mi.Mon.R && r.B >= mi.Mon.B;
    }

    static IntPtr lastIntruder = IntPtr.Zero;
    public static string LastRaise = "";

    // Something took the widget out of "always on top" (it then sat behind
    // ordinary windows): put it back. Returns true if it had to. Waits while
    // a fullscreen app is in front.
    public static bool EnsureTopmost(IntPtr h) {
      if (h == IntPtr.Zero || !IsWindowVisible(h)) return false;
      long ex = GetWindowLongPtr(h, -20).ToInt64();
      if ((ex & 0x8) != 0) return false;
      if (FullscreenInFront()) return false;
      SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0200);
      return true;
    }
    public static string ForegroundInfo() {
      IntPtr fg = GetForegroundWindow();
      if (fg == IntPtr.Zero) return "nothing";
      uint pid;
      GetWindowThreadProcessId(fg, out pid);
      string path = null;
      try { path = Win.PathOf(pid); } catch (Exception) { }
      return (path != null ? Path.GetFileName(path) : "?") + " / " + ClassOf(fg);
    }

    public static bool KeepOnTop(IntPtr h) {
      if (h == IntPtr.Zero || !IsWindowVisible(h)) return false;
      Rect me;
      if (!GetWindowRect(h, out me)) return false;
      Rect box;
      int kind = GetWindowRgnBox(h, out box);
      if (kind == 1) return false; // nothing of the widget is showing
      if (kind > 1) { me = new Rect { L = me.L + box.L, T = me.T + box.T, R = me.L + box.R, B = me.T + box.B }; }
      if (me.R - me.L < 2 || me.B - me.T < 2) return false;
      if (FullscreenInFront()) { lastIntruder = IntPtr.Zero; return false; }
      uint mine;
      GetWindowThreadProcessId(h, out mine);
      IntPtr w = GetTopWindow(IntPtr.Zero);
      int guard = 0;
      while (w != IntPtr.Zero && w != h && guard++ < 3000) {
        long ex = GetWindowLongPtr(w, -20).ToInt64();
        if ((ex & 0x8) != 0 && IsWindowVisible(w)) { // WS_EX_TOPMOST
          uint pid;
          GetWindowThreadProcessId(w, out pid);
          Rect r;
          if (pid != mine && GetWindowRect(w, out r) &&
              r.L < me.R && r.R > me.L && r.T < me.B && r.B > me.T && !Cloaked(w)) {
            long st = GetWindowLongPtr(w, -16).ToInt64();
            bool popupTool = (st & 0x80000000L) != 0 && (ex & 0x80) != 0; // menus, drop-downs
            bool clickThrough = (ex & 0x20) != 0 && (ex & 0x80000) != 0;  // see-through overlays
            string cls = ClassOf(w);
            // only app-sized windows: small floating toolbars (the Snipping
            // Tool's recording bar, mini players) are meant to sit on top
            if (!popupTool && !clickThrough && !leaveAlone.Contains(cls) && (r.R - r.L) >= 480 && (r.B - r.T) >= 240) {
              // only once it has stayed there for a moment (not a passing pop-up)
              if (lastIntruder == w) {
                SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0200);
                LastRaise = cls;
                lastIntruder = IntPtr.Zero;
                return true;
              }
              lastIntruder = w;
              return false;
            }
          }
        }
        w = GetWindow(w, 2); // next window down
      }
      lastIntruder = IntPtr.Zero;
      return false;
    }

    /* An ordinary window drawn over an always-on-top widget shouldn't be
       possible, yet it has happened (the widgets end up behind apps until
       Pane Killer restarts). When it does: note exactly what is on top
       (for the log), then switch the widget's "always on top" off and on
       again, which puts it back in front of every ordinary window. Returns
       a description when it had to step in, else null. */
    static int coverLogged = 0;
    static IntPtr stuckOver = IntPtr.Zero; // re-raising didn't help against this one
    static int stuckAt = 0;
    // (our own windows, like the black out screen, are meant to be on top)
    static readonly uint selfPid = (uint)Process.GetCurrentProcess().Id;
    public static string FixCovered(IntPtr h) {
      if (h == IntPtr.Zero || !IsWindowVisible(h)) return null;
      if (Blackout.Active || Dimmer.Active) return null;
      if ((GetWindowLongPtr(h, -20).ToInt64() & 0x8) == 0) return null; // EnsureTopmost's job
      Rect me;
      if (!GetWindowRect(h, out me)) return null;
      Rect box;
      int kind = GetWindowRgnBox(h, out box);
      if (kind == 1) return null; // nothing of the widget is showing
      if (kind > 1) me = new Rect { L = me.L + box.L, T = me.T + box.T, R = me.L + box.R, B = me.T + box.B };
      if (me.R - me.L < 4 || me.B - me.T < 4) return null;
      if (FullscreenInFront()) return null;
      uint mine;
      GetWindowThreadProcessId(h, out mine);
      IntPtr found = IntPtr.Zero;
      IntPtr w = GetTopWindow(IntPtr.Zero);
      int guard = 0;
      while (w != IntPtr.Zero && w != h && guard++ < 3000) {
        long ex = GetWindowLongPtr(w, -20).ToInt64();
        if ((ex & 0x8) == 0 && IsWindowVisible(w) && !Cloaked(w)) {
          uint pid;
          GetWindowThreadProcessId(w, out pid);
          Rect r;
          if (pid != mine && pid != selfPid && GetWindowRect(w, out r) && r.L < me.R && r.R > me.L && r.T < me.B && r.B > me.T &&
              (r.R - r.L) >= 200 && (r.B - r.T) >= 100 && !leaveAlone.Contains(ClassOf(w))) {
            found = w;
            break;
          }
        }
        w = GetWindow(w, 2);
      }
      if (found == IntPtr.Zero) return null;
      if (found == stuckOver && unchecked(Environment.TickCount - stuckAt) < 60000) return null;
      uint fpid;
      GetWindowThreadProcessId(found, out fpid);
      string fpath = null;
      try { fpath = Win.PathOf(fpid); } catch (Exception) { }
      string desc = (fpath != null ? Path.GetFileName(fpath) : "?") + " / " + ClassOf(found) +
        (Win.IsAdminProcess(fpid) ? " (admin)" : "") + ", widget ex-style 0x" + GetWindowLongPtr(h, -20).ToInt64().ToString("X") +
        ", in front: " + ForegroundInfo() + (Win.SelfElevated() ? ", we're admin" : ", we're not admin");
      SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0200);
      SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0200);
      // did that work? (is it still above us?)
      bool still = false;
      w = GetTopWindow(IntPtr.Zero);
      guard = 0;
      while (w != IntPtr.Zero && guard++ < 3000) {
        if (w == h) break;
        if (w == found) { still = true; break; }
        w = GetWindow(w, 2);
      }
      if (still) { stuckOver = found; stuckAt = Environment.TickCount; }
      if (unchecked(Environment.TickCount - coverLogged) < 20000 && !still) return null;
      coverLogged = Environment.TickCount;
      return desc + (still ? " -- STILL above the widget after re-raising it" : " -- re-raised");
    }

    // the process that started this one (instantly, unlike a WMI query)
    public static int ParentId() {
      try {
        ProcessBasicInformation pbi = new ProcessBasicInformation();
        int ret;
        using (Process me = Process.GetCurrentProcess())
          if (NtQueryInformationProcess(me.Handle, 0, ref pbi, Marshal.SizeOf(typeof(ProcessBasicInformation)), out ret) == 0)
            return pbi.InheritedFromUniqueProcessId.ToInt32();
      } catch (Exception) { }
      return 0;
    }
  }

  /* ---------- video preview pass-through ----------
     YouTube often hands out stream addresses that only work for the program
     that asked for them (yt-dlp, with its particular headers), so the
     preview player can't use them directly. The search panel registers an
     address here with the headers yt-dlp says to use, and the player streams
     it from 127.0.0.1 instead; seeking (Range requests) is passed along. */
  public static class MediaProxy {
    class Entry { public string Url; public string File; public List<KeyValuePair<string, string>> Headers; public long At; }
    static readonly Dictionary<string, Entry> map = new Dictionary<string, Entry>();
    static readonly object lk = new object();
    static bool netReady = false;
    public static string LastStatus = "";

    public static string Register(string url, string headersJson) {
      if (!netReady) {
        netReady = true;
        try {
          ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
          if (ServicePointManager.DefaultConnectionLimit < 24) ServicePointManager.DefaultConnectionLimit = 24;
        } catch (Exception) { }
      }
      Entry e = new Entry();
      e.Url = url;
      e.Headers = ParseHeaders(headersJson);
      e.At = Environment.TickCount & 0x7fffffffL;
      string key = Guid.NewGuid().ToString("N").Substring(0, 16);
      lock (lk) {
        map[key] = e;
        if (map.Count > 60) {
          string oldest = null;
          long at = long.MaxValue;
          foreach (KeyValuePair<string, Entry> kv in map) if (kv.Value.At < at) { at = kv.Value.At; oldest = kv.Key; }
          if (oldest != null) map.Remove(oldest);
        }
      }
      return key;
    }

    // a preview yt-dlp downloaded to a temp file
    public static string RegisterFile(string path) {
      if (string.IsNullOrEmpty(path) || !System.IO.File.Exists(path)) return "";
      Entry e = new Entry();
      e.File = path;
      e.Headers = new List<KeyValuePair<string, string>>();
      e.At = Environment.TickCount & 0x7fffffffL;
      string key = Guid.NewGuid().ToString("N").Substring(0, 16);
      lock (lk) map[key] = e;
      return key;
    }

    static void ServeFile(Stream s, string path, string range) {
      FileInfo fi = new FileInfo(path);
      if (!fi.Exists) {
        Raw(s, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
      }
      long total = fi.Length, start = 0, end = total - 1;
      bool partial = false;
      if (!string.IsNullOrEmpty(range)) {
        Match m = Regex.Match(range, "bytes=(\\d*)-(\\d*)");
        if (m.Success) {
          if (m.Groups[1].Value.Length > 0) {
            start = long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            if (m.Groups[2].Value.Length > 0) end = Math.Min(total - 1, long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));
          } else if (m.Groups[2].Value.Length > 0) {
            start = Math.Max(0, total - long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));
          }
          partial = true;
        }
      }
      if (start > end || start >= total) {
        Raw(s, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + total + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
      }
      string ext = fi.Extension.ToLowerInvariant();
      string type = ext == ".webm" ? "video/webm" : ext == ".m4a" ? "audio/mp4" : ext == ".mkv" ? "video/x-matroska" : ext == ".mp3" ? "audio/mpeg" : "video/mp4";
      long len = end - start + 1;
      StringBuilder h = new StringBuilder();
      h.Append(partial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
      h.Append("Content-Type: ").Append(type).Append("\r\nContent-Length: ").Append(len).Append("\r\n");
      if (partial) h.Append("Content-Range: bytes ").Append(start).Append('-').Append(end).Append('/').Append(total).Append("\r\n");
      h.Append("Accept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
      Raw(s, h.ToString());
      using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
        fs.Seek(start, SeekOrigin.Begin);
        byte[] buf = new byte[65536];
        long left = len;
        while (left > 0) {
          int n = fs.Read(buf, 0, (int)Math.Min(buf.Length, left));
          if (n <= 0) break;
          s.Write(buf, 0, n);
          left -= n;
        }
      }
    }

    static List<KeyValuePair<string, string>> ParseHeaders(string json) {
      List<KeyValuePair<string, string>> list = new List<KeyValuePair<string, string>>();
      if (string.IsNullOrEmpty(json)) return list;
      foreach (Match m in Regex.Matches(json, "\"((?:[^\"\\\\]|\\\\.)*)\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"")) {
        string k = m.Groups[1].Value, v = m.Groups[2].Value;
        try { k = Regex.Unescape(k); v = Regex.Unescape(v); } catch (Exception) { }
        list.Add(new KeyValuePair<string, string>(k, v));
      }
      return list;
    }

    static void Raw(Stream s, string text) {
      byte[] b = Encoding.ASCII.GetBytes(text);
      s.Write(b, 0, b.Length);
    }

    public static void Serve(Stream s, string key, string range) {
      Entry e;
      lock (lk) map.TryGetValue(key.Split('?')[0], out e);
      if (e == null) {
        Raw(s, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
        return;
      }
      if (e.File != null) {
        ServeFile(s, e.File, range);
        return;
      }
      HttpWebRequest rq = (HttpWebRequest)WebRequest.Create(e.Url);
      rq.Method = "GET";
      rq.Timeout = 20000;
      rq.ReadWriteTimeout = 30000;
      rq.AllowAutoRedirect = true;
      rq.KeepAlive = true;
      foreach (KeyValuePair<string, string> h in e.Headers) {
        string k = h.Key;
        try {
          if (k.Equals("User-Agent", StringComparison.OrdinalIgnoreCase)) rq.UserAgent = h.Value;
          else if (k.Equals("Accept", StringComparison.OrdinalIgnoreCase)) rq.Accept = h.Value;
          else if (k.Equals("Referer", StringComparison.OrdinalIgnoreCase)) rq.Referer = h.Value;
          else if (k.Equals("Range", StringComparison.OrdinalIgnoreCase) || k.Equals("Host", StringComparison.OrdinalIgnoreCase) ||
                   k.Equals("Connection", StringComparison.OrdinalIgnoreCase) || k.Equals("Content-Length", StringComparison.OrdinalIgnoreCase) ||
                   k.Equals("Accept-Encoding", StringComparison.OrdinalIgnoreCase)) continue;
          else rq.Headers[k] = h.Value;
        } catch (Exception) { }
      }
      if (!string.IsNullOrEmpty(range)) {
        Match m = Regex.Match(range, "bytes=(\\d*)-(\\d*)");
        if (m.Success && m.Groups[1].Value.Length > 0) {
          long a = long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
          if (m.Groups[2].Value.Length > 0) rq.AddRange(a, long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));
          else rq.AddRange(a);
        }
      }
      HttpWebResponse resp = null;
      try {
        resp = (HttpWebResponse)rq.GetResponse();
      } catch (WebException we) {
        resp = we.Response as HttpWebResponse;
        if (resp == null) {
          LastStatus = "no answer (" + we.Status + ")";
          Raw(s, "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
          return;
        }
      }
      using (resp) {
        int code = (int)resp.StatusCode;
        LastStatus = code.ToString(CultureInfo.InvariantCulture) + (string.IsNullOrEmpty(range) ? "" : " (" + range + ")");
        StringBuilder h = new StringBuilder();
        h.Append("HTTP/1.1 ").Append(code).Append(' ').Append(string.IsNullOrEmpty(resp.StatusDescription) ? "OK" : resp.StatusDescription).Append("\r\n");
        if (!string.IsNullOrEmpty(resp.ContentType)) h.Append("Content-Type: ").Append(resp.ContentType).Append("\r\n");
        if (resp.ContentLength >= 0) h.Append("Content-Length: ").Append(resp.ContentLength).Append("\r\n");
        string cr = resp.Headers["Content-Range"];
        if (!string.IsNullOrEmpty(cr)) h.Append("Content-Range: ").Append(cr).Append("\r\n");
        h.Append("Accept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
        Raw(s, h.ToString());
        using (Stream body = resp.GetResponseStream()) {
          byte[] buf = new byte[65536];
          int n;
          // ends with an exception when the player hangs up (it does, on seeks)
          while ((n = body.Read(buf, 0, buf.Length)) > 0) s.Write(buf, 0, n);
        }
      }
    }
  }
  /* ---------- footprint ----------
     How much memory and CPU all of Pane Killer is using: Zebar itself, its
     web views (one browser, its GPU process and the pages) and the helpers,
     found by walking the process tree down from Zebar. Written to the log
     now and then, so slowdowns on any PC can be looked into afterwards. */
  public static class Footprint {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcEntry {
      public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID;
      public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase;
      public uint dwFlags;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct MemCounters {
      public uint cb; public uint PageFaultCount;
      public UIntPtr PeakWorkingSetSize, WorkingSetSize, QuotaPeakPagedPoolUsage, QuotaPagedPoolUsage,
        QuotaPeakNonPagedPoolUsage, QuotaNonPagedPoolUsage, PagefileUsage, PeakPagefileUsage, PrivateUsage,
        PrivateWorkingSetSize;
      public ulong SharedCommitUsage;
    }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool First(IntPtr snap, ref ProcEntry e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Next(IntPtr snap, ref ProcEntry e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", EntryPoint = "K32GetProcessMemoryInfo")] static extern bool MemInfo(IntPtr h, ref MemCounters c, uint cb);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int infoClass, IntPtr buf, int len, out int retLen);

    // a process's command line (Windows 8.1 and later)
    static string CommandLine(IntPtr h) {
      try {
        int len;
        NtQueryInformationProcess(h, 60, IntPtr.Zero, 0, out len);
        if (len <= 0 || len > 1 << 20) return "";
        IntPtr buf = Marshal.AllocHGlobal(len);
        try {
          if (NtQueryInformationProcess(h, 60, buf, len, out len) != 0) return "";
          int bytes = Marshal.ReadInt16(buf) & 0xffff;
          IntPtr text = Marshal.ReadIntPtr(buf, IntPtr.Size);
          return text == IntPtr.Zero ? "" : Marshal.PtrToStringUni(text, bytes / 2);
        } finally { Marshal.FreeHGlobal(buf); }
      } catch (Exception) { return ""; }
    }
    // what a process is for: "gpu", "renderer", "network", "browser", "helper search"…
    static string Role(string exe, string cmd) {
      if (exe == "msedgewebview2.exe") {
        Match t = Regex.Match(cmd, "--type=([a-z-]+)");
        if (!t.Success) return "browser";
        string type = t.Groups[1].Value;
        if (type == "gpu-process") return "gpu";
        if (type == "utility") {
          Match u = Regex.Match(cmd, "--utility-sub-type=([A-Za-z.]+)");
          string sub = u.Success ? u.Groups[1].Value : "";
          if (sub.IndexOf("network", StringComparison.OrdinalIgnoreCase) >= 0) return "network";
          if (sub.IndexOf("storage", StringComparison.OrdinalIgnoreCase) >= 0) return "storage";
          if (sub.IndexOf("audio", StringComparison.OrdinalIgnoreCase) >= 0) return "audio";
          return "utility";
        }
        return type;
      }
      if (exe == "powershell.exe") {
        Match m = Regex.Match(cmd, "-mode\\s+([a-z]+)", RegexOptions.IgnoreCase);
        return "helper " + (m.Success ? m.Groups[1].Value : "?");
      }
      return exe.Replace(".exe", "");
    }

    static readonly Dictionary<uint, long> lastCpu = new Dictionary<uint, long>();
    static long lastAt = 0;

    class Group { public int n; public long mem; public long big; public long cpu; }

    // memory = private working set (what Task Manager shows in its Memory
    // column); cpu = share of the whole PC since the last report
    public static string Report(int rootPid) {
      if (rootPid <= 0) return "footprint: Zebar not found";
      var parent = new Dictionary<uint, uint>();
      var name = new Dictionary<uint, string>();
      IntPtr snap = CreateToolhelp32Snapshot(2, 0);
      if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return "footprint: no process list";
      try {
        ProcEntry e = new ProcEntry();
        e.dwSize = (uint)Marshal.SizeOf(typeof(ProcEntry));
        if (First(snap, ref e)) {
          do { parent[e.th32ProcessID] = e.th32ParentProcessID; name[e.th32ProcessID] = (e.szExeFile ?? "").ToLowerInvariant(); }
          while (Next(snap, ref e));
        }
      } finally { CloseHandle(snap); }

      // everything under Zebar (a parent id can be reused by a newer
      // process, so only follow parents that exist in this same list)
      var mine = new List<uint>();
      foreach (uint pid in name.Keys) {
        uint p = pid; int depth = 0;
        while (depth++ < 8) {
          if (p == (uint)rootPid) { mine.Add(pid); break; }
          uint up;
          if (!parent.TryGetValue(p, out up) || up == 0 || up == p || !name.ContainsKey(up)) break;
          p = up;
        }
      }

      long now = Environment.TickCount & 0x7fffffffL;
      long wall = lastAt > 0 ? now - lastAt : 0;
      var groups = new Dictionary<string, Group>();
      long total = 0, cpuTotal = 0;
      var seen = new Dictionary<uint, long>();
      var each = new List<KeyValuePair<long, string>>();
      foreach (uint pid in mine) {
        string n = name[pid];
        string g = n == "zebar.exe" ? "zebar" : n == "msedgewebview2.exe" ? "web views" : n == "powershell.exe" ? "helpers" : "other";
        long mem = 0, cpu = 0;
        IntPtr h = OpenProcess(0x1000, false, pid); // query limited information
        if (h != IntPtr.Zero) {
          try {
            MemCounters c = new MemCounters();
            c.cb = (uint)Marshal.SizeOf(typeof(MemCounters));
            if (MemInfo(h, ref c, c.cb)) {
              mem = (long)c.PrivateWorkingSetSize.ToUInt64();
              if (mem == 0) mem = (long)c.PrivateUsage.ToUInt64(); // older Windows
            } else {
              // older Windows: the shorter structure, without the private working set
              c.cb = (uint)(Marshal.SizeOf(typeof(MemCounters)) - IntPtr.Size - 8);
              if (MemInfo(h, ref c, c.cb)) mem = (long)c.PrivateUsage.ToUInt64();
            }
            string role = Role(n, CommandLine(h));
            each.Add(new KeyValuePair<long, string>(mem, role));
            long cr, ex, k, u;
            if (GetProcessTimes(h, out cr, out ex, out k, out u)) {
              long t = k + u; // 100 ns units
              seen[pid] = t;
              long before;
              if (lastCpu.TryGetValue(pid, out before)) cpu = Math.Max(0, t - before);
              else if (wall > 0) cpu = t; // started since the last report
            }
          } finally { CloseHandle(h); }
        }
        Group gr;
        if (!groups.TryGetValue(g, out gr)) { gr = new Group(); groups[g] = gr; }
        gr.n++; gr.mem += mem; gr.cpu += cpu;
        if (mem > gr.big) gr.big = mem;
        total += mem; cpuTotal += cpu;
      }
      lastCpu.Clear();
      foreach (var kv in seen) lastCpu[kv.Key] = kv.Value;
      lastAt = now;

      double cores = Math.Max(1, Environment.ProcessorCount);
      Func<long, string> mb = v => ((v + 524288) / 1048576).ToString(CultureInfo.InvariantCulture);
      Func<long, string> pct = v => wall > 0 ? (v / 10000.0 / wall / cores * 100).ToString("0.00", CultureInfo.InvariantCulture) + "%" : "-";
      var sb = new StringBuilder("footprint: " + mb(total) + " MB in " + mine.Count + " processes, cpu " + pct(cpuTotal));
      foreach (string g in new[] { "zebar", "web views", "helpers", "other" }) {
        Group gr;
        if (!groups.TryGetValue(g, out gr)) continue;
        sb.Append(" | " + g + (gr.n > 1 ? " x" + gr.n : "") + " " + mb(gr.mem) + " MB");
        if (gr.n > 1) sb.Append(" (biggest " + mb(gr.big) + ")");
        sb.Append(" cpu " + pct(gr.cpu));
      }
      if (wall > 0) sb.Append(" | over the last " + Math.Round(wall / 60000.0) + " min");
      // and each process, biggest first
      each.Sort((x, y) => y.Key.CompareTo(x.Key));
      sb.Append("\r\n    each:");
      foreach (var kv in each) sb.Append(" " + kv.Value + " " + mb(kv.Key) + ",");
      sb.Length--;
      return sb.ToString();
    }
  }
}
