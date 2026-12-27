using NpSolver;

if (args is ["--boards"])
{
    BoardChecks.Run();
    return;
}

var equity = new Equity();
if (args is ["--shared", var chanceFile])
{
    TurnChecks.Shared(equity, chanceFile);
    return;
}
if (args is ["--sizes", var sizingFile])
{
    SizeChecks.Run(equity, sizingFile);
    return;
}
if (args is ["--resume", var hu, var tri])
{
    RoundChecks.Run(equity, hu, tri);
    return;
}
if (args is ["--flop-signal", var high, var distribution])
{
    TurnChecks.Flop(equity, high, distribution);
    return;
}
if (args is ["--river-signal", var before, var after])
{
    TurnChecks.Signal(equity, before, after);
    return;
}
if (args is ["--recall", var cache])
{
    TurnChecks.Recall(equity, cache);
    return;
}
if (args is ["--field", var dealsFile, var opening, var steps])
{
    ThreeChecks.Field(equity, dealsFile, Enum.Parse<Seat>(opening), int.Parse(steps));
    return;
}
if (args is ["--turn", var basicCache, var turnCache])
{
    TurnChecks.Run(equity, basicCache, turnCache);
    return;
}
if (args is ["--joint", var threeFile, var roundsToTrain])
{
    ThreeChecks.Joint(equity, threeFile, int.Parse(roundsToTrain));
    return;
}
if (args is ["--squeeze", var triFile, var input, var iterations, .. var options])
{
    ThreeChecks.SqueezeProfile(equity, triFile, input, int.Parse(iterations), options);
    return;
}
if (args is ["--reference3", var triples])
{
    ThreeChecks.Run(equity, triples);
    return;
}
if (args is ["--profile", var path, var seat, var pre, var post, var rounds, var blend])
{
    var clock = System.Diagnostics.Stopwatch.StartNew();
    var table = Runouts.Load(path, equity);
    var result = Engine.Solve(equity, new Rules(100, .05, 4), new Sizing([2,2,2.3,2.5,3],3.2,4.2,4.4,2.25,2.5),
        Enum.Parse<Seat>(seat), table, new(int.Parse(pre), int.Parse(post), int.Parse(rounds), double.Parse(blend)), 5,
        (p,r) => {
            var bb = r.Spots.First(n => n.Actor == Seat.BB && n.Level == 2);
            Console.WriteLine($"{clock.Elapsed.TotalSeconds:F2}s round={p.Round} {r.Opener} open={r.OpenRate:P2} BB call={Engine.Frequency(bb, 1):P2} 3b={Engine.Frequency(bb, 2):P2} gain={p.Gain:F6} post={p.MaxPostGainFraction:P3} delta={p.RangeDelta:P2}");
        });
    foreach (var n in result.Spots)
        Console.WriteLine($"{n.Id,-16} {n.Actor} {string.Join(" ", n.Choices.Select((a,i) => $"{a.Move} {Engine.Frequency(n,i):P2}"))}");
    return;
}
CardChecks.Run(equity, args.Contains("--reference"));
PushChecks.Run(equity);
TreeChecks.Run(equity);
Console.WriteLine("All selected checks passed.");

static class Check
{
    public static void That(bool ok, string description)
    {
        if (!ok) throw new InvalidOperationException(description);
    }

    public static void Near(double actual, double expected, double eps, string description)
    {
        That(Math.Abs(actual - expected) <= eps, $"{description}: got {actual}, expected {expected} ± {eps}");
    }
}
