param([int]$AppProcessId, [string]$Item)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class NativeMenu {
    private delegate bool Visitor(IntPtr window, IntPtr unused);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect {
        public int Left, Top, Right, Bottom;
    }

    [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor callback, IntPtr unused);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder value, int size);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr value);
    [DllImport("user32.dll")] private static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetMenuString(IntPtr menu, uint item, StringBuilder value, int size, uint flags);
    [DllImport("user32.dll")] private static extern bool GetMenuItemRect(IntPtr window, IntPtr menu, uint item, out Rect rect);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);

    public static string[] Choose(int pid, string label, out bool clicked) {
        var seen = new List<string>();
        bool selected = false;
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            uint process;
            GetWindowThreadProcessId(window, out process);
            var className = new StringBuilder(64);
            GetClassName(window, className, className.Capacity);
            if (process != pid || !IsWindowVisible(window) || className.ToString() != "#32768") return true;
            IntPtr menu;
            if (SendMessageTimeout(window, 0x01E1, IntPtr.Zero, IntPtr.Zero, 2, 500, out menu) == IntPtr.Zero) return true;
            int count = GetMenuItemCount(menu);
            for (uint i = 0; i < count; i++) {
                var text = new StringBuilder(512);
                GetMenuString(menu, i, text, text.Capacity, 0x400);
                seen.Add(text.ToString());
                if (!text.ToString().Equals(label, StringComparison.OrdinalIgnoreCase)) continue;
                Rect rect;
                if (!GetMenuItemRect(IntPtr.Zero, menu, i, out rect)) continue;
                if (!SetCursorPos((rect.Left + rect.Right) / 2, (rect.Top + rect.Bottom) / 2)) continue;
                mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
                mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
                selected = true;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        clicked = selected;
        return seen.ToArray();
    }
}
'@

$limit = (Get-Date).AddSeconds(8)
$labels = @()
do {
    $clicked = $false
    $names = [NativeMenu]::Choose($AppProcessId, $Item, [ref]$clicked)
    if ($clicked) { exit 0 }
    $labels += $names
    Start-Sleep -Milliseconds 150
} while ((Get-Date) -lt $limit)
throw "The active native menu did not contain '$Item'. Found: $($labels | Sort-Object -Unique)"
