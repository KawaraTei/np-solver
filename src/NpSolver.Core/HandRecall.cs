namespace NpSolver;

using static Cards;

// Hold the opponent's learned policy fixed. With the same flop, turn
// and river buckets, let one player remember their starting class as
// well. This is an information diagnostic, not a replacement strategy.
public sealed record RecallValue(double Weight, double Checkdown, double Played, double Best, double[] ByFlop);
public sealed record RecallReport(RecallValue Pooled, RecallValue[] Hands, double WeightedBest, double GameGain);

public sealed class HandRecall
{
    private readonly Runouts.Indexed rows;
    private readonly Equity eq;
    private readonly double[]? thirdFold;
    public string CacheName { get; }

    // The caller owns the stream for the lifetime of this single-threaded audit.
    public HandRecall(BinaryReader reader, Equity eq, Projection? projection, double[]? folded)
    {
        rows = new(reader, eq);
        var r = rows.Layout;
        CacheName = Runouts.CacheName(r.Flops, r.Samples, r.Seed, r.Turns, r.PublicFlops, r.StrengthDraws);
        this.eq = eq;
        if ((projection == null) != (folded == null)) throw new ArgumentException("Missing folded player.");
        thirdFold = projection?.FoldWeights(folded!);
    }

    // The last seat to fold can affect how often an opener calls a 3-bet.
    public double[] OpponentMass(double[] range)
    {
        double[] result = new double[Classes];
        for (int h = 0; h < Classes; ++h)
        for (int v = 0; v < Classes; ++v)
        {
            int i = h * Classes + v;
            result[h] += eq.Given[i] * range[v] * (thirdFold?[i] ?? 1);
        }
        return result;
    }

    public RecallReport Evaluate(Rules rules, double pot, double behind, double[] hero, double[] opponent,
        bool inPosition, int steps, CancellationToken cancel = default)
    {
        rules.Check();
        if (!(pot > 0 && behind > 0) || steps < 1 ||
            new[] { hero, opponent }.Any(a => a.Length != Classes || a.Any(p => !(p >= 0 && p <= 1))))
            throw new ArgumentException("Invalid replay.");
        var joint = new Joint(rows.Layout, eq, inPosition ? opponent : hero, inPosition ? hero : opponent,
            thirdFold, rows);
        var game = new Postflop(joint, rules, pot, behind);
        return game.Recall(rows.Layout, eq, hero, opponent, thirdFold, inPosition ? 1 : 0, steps, cancel);
    }
}

internal sealed partial class Postflop
{
    internal RecallReport Recall(Runouts data, Equity eq, double[] hero, double[] opponent,
        double[]? thirdFold, int seat, int steps, CancellationToken cancel)
    {
        var policies = new double[data.PublicFlops][][][];
        var solution = Solve(steps, byGroup: policies);
        double total = chance.Deals;
        var output = new double[ones.Length];

        RecallValue Replay(double weight)
        {
            double check = 0, played = 0, best = 0;
            var byFlop = new double[policies.Length];
            for (group = 0; group < policies.Length; ++group)
            {
                cancel.ThrowIfCancellationRequested();
                for (int i = 0; i < nodes.Count; ++i) nodes[i].Policy.SetPlay(policies[group][i]);
                // t is zero after training. The two traversals never update
                // regrets. Only the second maximizes over the hero's choices.
                Visit(root, seat, ones, ones, output, false);
                double value = output.Sum();
                Visit(root, seat, ones, ones, output, true);
                double optimal = output.Sum();
                var s = chance.Streets[0];
                int cells = s.Width * s.Width;
                double equity = 0;
                for (int i = group * cells; i < (group + 1) * cells; ++i)
                    equity += s.Win[seat][i];
                double passive = equity * (pot - rules.Fee(pot));
                byFlop[group] = value - passive;
                check += passive;
                played += value;
                best += optimal;
            }
            if (!(best >= played - 1e-8)) throw new InvalidOperationException("Invalid best response.");
            return new(weight, check, played, best, byFlop);
        }

        var pooled = Replay(1);
        var hands = new RecallValue[Classes];
        var one = new double[Classes];
        for (int h = 0; h < Classes; ++h)
        {
            one[h] = 1;
            chance.Recondition(data, eq, seat == 0 ? one : opponent, seat == 0 ? opponent : one, thirdFold);
            hands[h] = Replay(hero[h] * chance.Deals / total);
            one[h] = 0;
        }
        // Conditioning on a starting hand without changing actions must
        // reproduce the complete strategy EV. Maximizing separately can
        // only help. These checks also cover asymmetric range weights.
        double mean = hands.Sum(h => h.Weight * h.Best);
        if (Math.Abs(hands.Sum(h => h.Weight) - 1) > 1e-8 ||
            Math.Abs(hands.Sum(h => h.Weight * h.Played) - pooled.Played) > 1e-7 ||
            Math.Abs(hands.Sum(h => h.Weight * h.Checkdown) - pooled.Checkdown) > 1e-7 ||
            pooled.Best - pooled.Played > solution.Gain + 1e-7 || mean < pooled.Best - 1e-7)
            throw new InvalidOperationException("Hand-conditional replays disagree with the original game.");
        return new(pooled, hands, mean, solution.Gain);
    }
}
