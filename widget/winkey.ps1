# Pane Killer: Windows key catcher (runs with administrator rights)
#
# Windows doesn't let normal programs see keys pressed while an
# administrator app (Task Manager, installers, some games) is in front, so
# Pane Killer's own catcher misses the Windows key there and Start opens.
# This small script is installed once to C:\Program Files\PaneKiller and
# started at sign-in by the scheduled task "\PaneKiller\Win key", with
# administrator rights, so it sees the key everywhere.
#
# It only takes over the Windows key while Pane Killer's search is running
# (it looks for the signal the search creates). If Pane Killer is closed,
# the Windows key opens Start as usual. Win+E, Win+D and other shortcuts
# always pass straight through.
#
# Version: 2 (lets the search take the keyboard when an admin app is in front)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace PaneKiller {
  public static class WinKey {
    delegate IntPtr LowLevelProc(int code, IntPtr w, IntPtr l);
    [StructLayout(LayoutKind.Sequential)]
    struct KbdInfo { public uint vk; public uint scan; public uint flags; public uint time; public UIntPtr extra; }
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, LowLevelProc fn, IntPtr mod, uint thread);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);

    static LowLevelProc proc = Callback;
    static IntPtr hook = IntPtr.Zero;
    static bool winDown = false;
    static bool other = false;
    static uint winVk = 0x5B;

    // Pane Killer's search is running and listening
    static bool SearchListening() {
      try {
        using (EventWaitHandle e = EventWaitHandle.OpenExisting(@"Local\PaneKillerWinKey")) return true;
      } catch (Exception) { return false; }
    }
    static void TellSearch() {
      try {
        using (EventWaitHandle e = EventWaitHandle.OpenExisting(@"Local\PaneKillerWinKey")) e.Set();
      } catch (Exception) { }
    }

    static IntPtr Callback(int n, IntPtr w, IntPtr l) {
      if (n >= 0) {
        KbdInfo k = (KbdInfo)Marshal.PtrToStructure(l, typeof(KbdInfo));
        bool injected = (k.flags & 0x10) != 0;
        int msg = w.ToInt32();
        bool down = msg == 0x100 || msg == 0x104;
        bool up = msg == 0x101 || msg == 0x105;
        if (!injected) {
          if (k.vk == 0x5B || k.vk == 0x5C) {
            if (down) {
              if (!winDown) { winDown = true; other = false; winVk = k.vk; }
            } else if (up && winDown) {
              winDown = false;
              if (!other && SearchListening()) {
                // slip in an unused key so Windows doesn't open Start, then
                // let go of the Windows key and open Pane Killer's search
                keybd_event(0xE8, 0, 0, UIntPtr.Zero);
                keybd_event(0xE8, 0, 2, UIntPtr.Zero);
                keybd_event((byte)winVk, 0, 2, UIntPtr.Zero);
                // Windows only lets the program that got the key press bring
                // a window to the front, and here that's us, not the search.
                // Pass that permission on so the search gets the keyboard.
                AllowSetForegroundWindow(-1);
                TellSearch();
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

    public static void Run() {
      bool fresh;
      // one copy only; Pane Killer's search also checks this to know the
      // catcher is running (and leaves the key to it)
      using (Mutex m = new Mutex(true, @"Local\PaneKillerElevatedHook", out fresh)) {
        if (!fresh) return;
        hook = SetWindowsHookEx(13, proc, GetModuleHandle(null), 0);
        if (hook == IntPtr.Zero) throw new Exception("could not watch the keyboard");
        System.Windows.Forms.Application.Run();
      }
    }
  }
}
'@
[PaneKiller.WinKey]::Run()
