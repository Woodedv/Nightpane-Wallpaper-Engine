namespace Nightpane;

internal static class Program
{
    private const string MutexName = "Nightpane.SingleInstance.v1";
    private const string ShowEventName = "Nightpane.ShowLibrary.v1";

    [STAThread]
    private static void Main(string[] args)
    {
        using var mutex = new Mutex(true, MutexName, out bool first);
        if (!first)
        {
            // Already running: ask the running copy to open its window.
            try { EventWaitHandle.OpenExisting(ShowEventName).Set(); } catch { }
            return;
        }

        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        var ui = new WindowsFormsSynchronizationContext();
        SynchronizationContext.SetSynchronizationContext(ui);
        var engine = new Engine();

        using var showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEventName);
        ThreadPool.RegisterWaitForSingleObject(showEvent, (_, _) => ui.Post(_ => engine.ShowLibrary(), null), null, -1, false);

        if (!args.Contains("--background")) engine.ShowLibrary();
        Application.Run(engine);
    }
}
