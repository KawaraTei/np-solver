using System.Diagnostics;
using NpSolver;

var clock = Stopwatch.StartNew();
void Log(string message) => Console.WriteLine($"[{clock.Elapsed.TotalSeconds,7:F1}s] {message}");

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };

if (args is ["prepare", var path, var buckets, var samples, var seed, var workers])
{
    var table = Runouts.Build(new Equity(), int.Parse(buckets), int.Parse(samples), int.Parse(seed),
        int.Parse(workers), Log, stop.Token);
    table.Save(path);
    Log($"Saved {new FileInfo(path).Length / 1048576.0:F1} MiB, peak {Process.GetCurrentProcess().PeakWorkingSet64 / 1048576.0:F1} MiB");
    return 0;
}
Console.Error.WriteLine("Usage: NpSolver prepare <cache> <flop buckets> <samples> <seed> <workers>");
return 2;
