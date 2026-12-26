using NpSolver;

var equity = new Equity();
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
