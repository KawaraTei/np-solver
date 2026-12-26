namespace NpSolver;

using static Cards;

public sealed record Accuracy(int Preflop, int Postflop, int Rounds, double Blend)
{
    public void Check()
    {
        if (Preflop is < 1 or > 100_000 || Postflop is < 1 or > 10_000 || Rounds is < 1 or > 100 ||
            !(Blend is > 0 and <= 1)) throw new ArgumentException("Invalid iteration settings.");
    }
}

public sealed record Progress(int Round, double Open, double Gain, double MaxPostGainFraction, double RangeDelta);

public static class Engine
{
    public static Result Solve(Equity eq, Rules rules, Sizing sizes, Seat opener, Runouts runouts,
        Accuracy accuracy, int threads, Action<Progress, Result>? onRound = null, CancellationToken cancel = default,
        RoundCheckpoint? checkpoint = null, DirectStudy? study = null)
    {
        accuracy.Check();
        var tree = new Preflop(eq, rules, sizes, opener, study);
        int start = checkpoint?.Restore(tree.Prices(), accuracy.Rounds) ?? 0;
        tree.Train(accuracy.Preflop, cancel);
        var result = tree.Finish();
        void Report(Progress progress)
        {
            checkpoint?.Record(progress, accuracy.Rounds, tree.Prices());
            onRound?.Invoke(progress, result);
        }
        if (start == 0) Report(new(0, result.OpenRate, result.Gain, 0, 0));
        for (int round = start + 1; round <= accuracy.Rounds; ++round)
        {
            // Smooth the outer iteration: later best replies should not replace an
            // entire continuation table when only a few boundary hands have moved.
            double blend = round == 1 ? 1 : Math.Min(accuracy.Blend, 2.0 / (round + 1));
            var (next, postGain) = tree.Refine(runouts, accuracy.Postflop, blend, threads, cancel);
            tree = next;
            tree.Train(accuracy.Preflop, cancel);
            var previous = result;
            result = tree.Finish();
            double delta = 0;
            if (study == null)
            {
                for (int i = 0; i < Classes; ++i)
                    delta += Combos(i) * Math.Abs(result.Spots[0].Mix[1][i] - previous.Spots[0].Mix[1][i]) / Pairs;
            }
            else
            {
                // The opening is locked. Measure movement at the defender's
                // decision, conditioning on reaching it with legal cards.
                var response = result.Spots[1];
                for (int i = 0; i < Classes; ++i)
                for (int a = 0; a < response.Choices.Length; ++a)
                    delta += Combos(i) * response.Reach[i] *
                        Math.Abs(response.Mix[a][i] - previous.Spots[1].Mix[a][i]) / (2 * Pairs * result.OpenRate);
            }
            Report(new(round, result.OpenRate, result.Gain, postGain, delta));
        }
        return result;
    }

    public static double Frequency(Spot n, int action)
    {
        double total = 0, weight = 0;
        for (int i = 0; i < Classes; ++i)
        {
            double w = Combos(i) * n.Reach[i];
            weight += w;
            total += w * n.Mix[action][i];
        }
        return weight > 0 ? total / weight : 0;
    }
}
