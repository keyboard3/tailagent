using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Automation;

internal class CalculatorControl {
    static AutomationElement Find(AutomationElement root, string id) {
        var nodes = root.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.AutomationIdProperty, id));
        if (nodes.Count != 1) throw new InvalidOperationException();
        return nodes[0];
    }

    internal static string Run(AutomationElement window, string key) {
        const string keys = "+-*/=C.";
        string[] buttons = {"plusButton","minusButton","multiplyButton","divideButton",
            "equalButton","clearButton","decimalSeparatorButton"};
        if (key != "read") {
            if (key.Length != 1) throw new ArgumentException();
            int index = keys.IndexOf(key);
            string id;
            if (index >= 0) id = buttons[index];
            else if ("0123456789".Contains(key)) id = "num" + key + "Button";
            else throw new ArgumentException();
            var item = Find(window,id);
            if (item.Current.IsOffscreen || !item.Current.IsEnabled) throw new InvalidOperationException();
            ((InvokePattern)item.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
            Thread.Sleep(200);
        }
        return Find(window,"CalculatorResults").Current.Name;
    }

    static AutomationElement Target(string expected) {
        var apps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"WindowsApps");
        int session = Process.GetCurrentProcess().SessionId;
        AutomationElement target = null;
        foreach (var p in Process.GetProcessesByName("CalculatorApp")) using (p) {
            if (p.SessionId != session) continue;
            var file = new FileInfo(p.MainModule.FileName);
            if (!String.Equals(file.Directory.Parent.FullName, apps, StringComparison.OrdinalIgnoreCase)
                || !file.Directory.Name.StartsWith("Microsoft.WindowsCalculator_",StringComparison.OrdinalIgnoreCase)
                || !file.Directory.Name.EndsWith("__8wekyb3d8bbwe",StringComparison.OrdinalIgnoreCase)
                || !String.Equals(file.Name,"CalculatorApp.exe",StringComparison.OrdinalIgnoreCase)) continue;
            if (target != null || p.MainWindowHandle == IntPtr.Zero) throw new InvalidOperationException();
            target = AutomationElement.FromHandle(p.MainWindowHandle);
            if (target.Current.ProcessId != p.Id || target.Current.IsOffscreen) throw new InvalidOperationException();
            string identity = p.Id + ":" + p.StartTime.Ticks + ":" + p.MainWindowHandle.ToInt64();
            if (expected.Length > 0 && expected != identity) throw new InvalidOperationException();
            Console.WriteLine(identity);
        }
        if (target == null) throw new InvalidOperationException();
        return target;
    }

    static int Main(string[] args) {
        try {
            Console.OutputEncoding = new System.Text.UTF8Encoding(false);
            Console.WriteLine(Run(Target(args[1]),args[0]));
            return 0;
        } catch { return 1; }
    }
}
