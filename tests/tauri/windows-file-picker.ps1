param([int]$AppProcessId, [string]$Title, [string]$File)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class NativeFilePicker {
    private delegate bool Visitor(IntPtr window, IntPtr unused);

    [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor callback, IntPtr unused);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, Visitor callback, IntPtr unused);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, string lParam,
        uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, StringBuilder lParam,
        uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam,
        uint flags, uint timeout, out IntPtr result);

    public static bool Visible(IntPtr dialog) { return IsWindowVisible(dialog); }

    private static string ReadText(IntPtr control, int length) {
        var entered = new StringBuilder(length + 1);
        IntPtr result;
        if (SendMessageTimeout(control, 0x000D, (IntPtr)entered.Capacity, entered, 2, 2000, out result) == IntPtr.Zero)
            return null;
        return entered.ToString();
    }

    private static void SetPath(IntPtr field, string file) {
        IntPtr result;
        // WM_SETTEXT crosses process boundaries safely, and EN_CHANGE/CBN_EDITCHANGE notify IFileSaveDialog to commit the new path.
        if (SendMessageTimeout(field, 0x000C, IntPtr.Zero, file, 2, 2000, out result) == IntPtr.Zero || result == IntPtr.Zero)
            throw new InvalidOperationException("Could not enter the requested file path");
        if (ReadText(field, file.Length) != file)
            throw new InvalidOperationException("The filename field did not retain the requested path");
        IntPtr parent = GetParent(field);
        if (parent != IntPtr.Zero) {
            int fieldId = GetDlgCtrlID(field);
            IntPtr ignored;
            SendMessageTimeout(parent, 0x0111, (IntPtr)((0x0400 << 16) | (fieldId & 0xFFFF)), field, 2, 2000, out ignored); // EN_UPDATE
            SendMessageTimeout(parent, 0x0111, (IntPtr)((0x0300 << 16) | (fieldId & 0xFFFF)), field, 2, 2000, out ignored); // EN_CHANGE
            var kind = new StringBuilder(64);
            GetClassName(parent, kind, kind.Capacity);
            if (kind.ToString() == "ComboBox") {
                IntPtr grandparent = GetParent(parent);
                if (grandparent != IntPtr.Zero) {
                    int comboId = GetDlgCtrlID(parent);
                    SendMessageTimeout(grandparent, 0x0111, (IntPtr)((6 << 16) | (comboId & 0xFFFF)), parent, 2, 2000, out ignored); // CBN_EDITUPDATE
                    SendMessageTimeout(grandparent, 0x0111, (IntPtr)((5 << 16) | (comboId & 0xFFFF)), parent, 2, 2000, out ignored); // CBN_EDITCHANGE
                }
            }
        }
    }

    public static string Select(int pid, string title, string file, out IntPtr submitted) {
        var windows = new List<string>();
        var selected = IntPtr.Zero;
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != pid || !IsWindowVisible(window)) return true;
            var text = new StringBuilder(256);
            var kind = new StringBuilder(64);
            GetWindowText(window, text, text.Capacity);
            GetClassName(window, kind, kind.Capacity);
            windows.Add(kind.ToString() + " " + text);
            if (kind.ToString() != "#32770" || (!String.IsNullOrEmpty(title) && text.ToString() != title)) return true;
            var field = IntPtr.Zero;
            var open = IntPtr.Zero;
            var controls = new List<string>();
            EnumChildWindows(window, delegate(IntPtr child, IntPtr ignored) {
                if (!IsWindowVisible(child)) return true;
                GetClassName(child, kind, kind.Capacity);
                var name = kind.ToString();
                var id = GetDlgCtrlID(child);
                if (name == "Button" || name == "Edit" || name.StartsWith("ComboBox")) {
                    controls.Add(name + ":" + id);
                }
                if (name == "Button" && id == 1) open = child;
                if (name == "Edit") {
                    if (id == 1001 && field == IntPtr.Zero) field = child;
                    for (var parent = child; parent != window && parent != IntPtr.Zero; parent = GetParent(parent)) {
                        if (GetDlgCtrlID(parent) != 1148) continue;
                        field = child;
                        break;
                    }
                }
                return true;
            }, IntPtr.Zero);
            if (field == IntPtr.Zero || open == IntPtr.Zero) {
                windows.Add("Could not find the filename or confirmation control: " + String.Join(", ", controls));
                return true;
            }
            SetPath(field, file);
            var clicked = PostMessage(GetParent(open), 0x0111, (IntPtr)1, open); // WM_COMMAND / IDOK
            if (clicked) selected = window;
            return !clicked;
        }, IntPtr.Zero);
        submitted = selected;
        return String.Join("; ", windows);
    }
}
'@
$limit = (Get-Date).AddSeconds(15)
do {
    $submitted = [IntPtr]::Zero
    $windows = [NativeFilePicker]::Select($AppProcessId, $Title, $File, [ref]$submitted)
    if ($submitted -ne [IntPtr]::Zero) {
        do {
            if (![NativeFilePicker]::Visible($submitted)) { exit 0 }
            Start-Sleep -Milliseconds 150
        } while ((Get-Date) -lt $limit)
        throw 'The native picker stayed open after submitting the requested path'
    }
    Start-Sleep -Milliseconds 150
} while ((Get-Date) -lt $limit)
throw "Could not select a file in the native picker for process ${AppProcessId}. Visible windows: $windows"
