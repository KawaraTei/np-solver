using System.Diagnostics;
using NpSolver;

var clock = Stopwatch.StartNew();
void Log(string message) => Console.WriteLine($"[{clock.Elapsed.TotalSeconds,7:F1}s] {message}");

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };

try
{
    string? checkpointAt = null;
    if (args is ["horizon", .., "--checkpoint-at", var checkpoints])
    {
        checkpointAt = checkpoints;
        args = args[..^2];
    }
    if (args is ["prepare", var path, var buckets, var samples, var seed, var workers, .. var tail] && tail.Length <= 1)
    {
        Runouts.Prepare(path, new Equity(), int.Parse(buckets), int.Parse(samples), int.Parse(seed),
            int.Parse(workers), Log, stop.Token, tail.Length == 0 ? 1 : int.Parse(tail[0]));
        Log($"Saved {new FileInfo(path).Length / 1048576.0:F1} MiB");
    }
    else if (args is ["prepare3", var destination, var draws, var triSeed, var count])
    {
        var tri = ThreeWayChance.Build(new Equity(), int.Parse(draws), int.Parse(triSeed), int.Parse(count), Log, stop.Token);
        tri.Save(destination);
        Log($"Saved {new FileInfo(destination).Length / 1048576.0:F1} MiB");
    }
    else if (args is ["solve", var config, var output, var cache, .. var targets])
        Batch.Solve(Batch.ReadSettings(config), output, cache, Log, stop.Token, targets);
    else if (args is ["boards", var book, var lib, var result, .. var boards])
        Batch.Boards(book, lib, result, boards, Log, stop.Token);
    else if (args is ["raised-ranges", var rangesBook, var rangesLib, var rangesOut])
        Batch.RaisedRangesFile(rangesBook, rangesLib, rangesOut);
    else if (args is ["raised-input", var specRaised, var rangeFile, var idRaised, var outRaised, .. var cpu]
        && cpu is [] or ["one" or "three", _] or ["one" or "three", _, "--policy"])
        Batch.RaisedInput(specRaised, rangeFile, idRaised, outRaised, cpu.FirstOrDefault(),
            cpu.Length == 0 ? 0 : int.Parse(cpu[1]), cpu.Length == 3);
    else if (args is ["runout-study", var bookFile, var catalog, var original, var planFile, var root, var jobs])
        Batch.RunoutStudy(bookFile, catalog, original, planFile, root, int.Parse(jobs), Log, stop.Token);
    else if (args is ["horizon", var specFile, var libPath, var studyFolder, var mode, var flop, var stages, .. var cbArgs]
        && cbArgs is [] or ["--sizes"] or ["--sizes", "--probe", _] or ["--sizes", "--prices"]
            or ["--sizes", "--prices", "--audit", _] or ["--sizes", "--lock", "BTN" or "BB", _])
        Batch.Horizon(specFile, libPath, studyFolder, mode, flop, stages, cbArgs.Length>0,
            cbArgs.Length == 3 ? cbArgs[2] : null, cbArgs is [_, "--prices", ..],
            cbArgs.Length == 4 ? cbArgs[3] : null, cbArgs is [_, "--lock", _, _] ? cbArgs[2] : null,
            checkpointAt, Log, stop.Token);
    else if (args is ["cache", var spec, var directory, var stack])
        Batch.Prepare(Batch.ReadSettings(spec), directory, int.Parse(stack), Log, stop.Token);
    else if (args is ["feedback", var pf, var srp, var rootLib, var chance, var destStudy, .. var study] && study.Length <= 1)
        Batch.Feedback(Batch.ReadSettings(pf), srp, rootLib, chance, destStudy, study.FirstOrDefault(), Log, stop.Token);
    else if (args is ["sizes", var cfg, var source, var tab, var plan, var dest])
        Batch.Sizes(Batch.ReadSettings(cfg), source, tab, plan, dest, Log, stop.Token);
    else if (args is ["audit", var settings, var cacheDir, var depth, var decision, .. var hands])
        Batch.Audit(Batch.ReadSettings(settings), cacheDir, int.Parse(depth), decision, hands, Log, stop.Token);
    else if (args is ["recall", var library, var caches, var chips, var bb, .. var options])
        Batch.Recall(library, caches, int.Parse(chips), bb, options, Log, stop.Token);
    else
    {
        Console.Error.WriteLine("NpSolver solve <config.json> <output folder> <cache folder> [stack or stack-tree] ...");
        Console.Error.WriteLine("NpSolver boards <config.json> <library> <result folder> [board IDs...] [--probe=n|--equity-only|--flop-only]");
        Console.Error.WriteLine("NpSolver runout-study <boards.json> <library> <board results> <plan.json> <output> <workers>");
        Console.Error.WriteLine("NpSolver horizon <boards.json> <library> <result folder> turn|river <board ID> <steps,steps,...> [--sizes [--probe turn-bets|turn-raises | --prices [--audit <paired>] | --lock BTN|BB <paired>]] [--checkpoint-at <intermediate steps>]");
        Console.Error.WriteLine("NpSolver raised-ranges <boards.json> <library> <ranges.json>");
        Console.Error.WriteLine("NpSolver raised-input <boards.json> <ranges.json> <board ID> <folder> [one|three <CPU steps> [--policy]]");
        Console.Error.WriteLine("NpSolver cache <config.json> <cache folder> <stack>");
        Console.Error.WriteLine("NpSolver feedback <config.json> <boards.json> <library> <cache> <experiment folder> [prices.json]");
        Console.Error.WriteLine("NpSolver sizes <config.json> <library> <cache folder> <scan.json> <results folder>");
        Console.Error.WriteLine("NpSolver audit <config.json> <cache folder> <stack> <decision ID> <hand> ...");
        Console.Error.WriteLine("NpSolver recall <library> <cache folder> <stack> <BB decision> [--table=name.bin] [--replay=name.bin] [--range-table|--range-river|--range-all|--range-opponent|--range-outcomes] [--flop-bets=33,75] [--steps=n] [hands...]");
        Console.Error.WriteLine("NpSolver prepare <cache file> <flop groups> <samples> <seed> <workers> [turn groups per flop]");
        Console.Error.WriteLine("NpSolver prepare3 <cache file> <samples per triple> <seed> <workers>");
        return 2;
    }
    Log($"Done. Peak working set: {Process.GetCurrentProcess().PeakWorkingSet64 / 1048576.0:F1} MiB");
    return 0;
}
catch (OperationCanceledException)
{
    Log("Stopped. Run the same command to resume from saved rounds and completed trees.");
    return 130;
}
catch (Exception e)
{
    Console.Error.WriteLine(e.GetBaseException().Message);
    return 1;
}
