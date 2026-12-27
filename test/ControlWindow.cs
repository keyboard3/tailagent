using System;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Interop;

class ControlWindow {
    [STAThread]
    static int Main() {
        var result = new TextBlock {Text="ready"};
        AutomationProperties.SetAutomationId(result,"CalculatorResults");
        var key = new Button {Content="7"};
        AutomationProperties.SetAutomationId(key,"num7Button");
        key.Click += delegate { result.Text = "verified 7"; };
        var panel = new StackPanel();
        panel.Children.Add(result);
        panel.Children.Add(key);
        var win = new Window {Title="MobiDesk UI test", Width=220, Height=130,
            ShowActivated=false, ShowInTaskbar=false, Content=panel};
        int code = 1;
        win.ContentRendered += delegate {
            var handle = new WindowInteropHelper(win).Handle;
            ThreadPool.QueueUserWorkItem(delegate {
                try {
                    var own = AutomationElement.FromHandle(handle);
                    if (CalculatorControl.Run(own,"read") != "ready") return;
                    if (CalculatorControl.Run(own,"7") != "verified 7") return;
                    code = 0;
                } finally { win.Dispatcher.BeginInvoke(new Action(win.Close)); }
            });
        };
        win.ShowDialog();
        return code;
    }
}
