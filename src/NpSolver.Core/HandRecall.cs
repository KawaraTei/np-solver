namespace NpSolver;

using static Cards;

// Hold the opponent's learned policy fixed. With the same flop, turn
// and river buckets, let one player remember their starting class as
// well. This is an information diagnostic, not a replacement strategy.
public sealed record ReplayValue(double Played, double Response, double[] Betting, double[] Responding);
public sealed record RecallValue(double Weight, double Checkdown, double Played, double Best, double[] ByFlop,
    ReplayValue? Replay);
public sealed record RecallReport(RecallValue Pooled, RecallValue[] Hands, double WeightedBest, double GameGain,
    double? ReplayedMean);

public sealed class HandRecall
{
    private readonly Runouts.Indexed rows;
    private readonly Runouts.Indexed? holdout;
    private readonly Equity eq;
    private readonly double[]? thirdFold;
    public string CacheName { get; }
    public string? HoldoutName { get; }

    // The caller owns the stream for the lifetime of this single-threaded audit.
    public HandRecall(BinaryReader reader, Equity eq, Projection? projection, double[]? folded,
        BinaryReader? evaluation = null)
    {
        rows = new(reader, eq);
        var r = rows.Layout;
        CacheName = Runouts.CacheName(r.Flops, r.Samples, r.Seed, r.Turns, r.PublicFlops, r.StrengthDraws, r.Signal);
        if (evaluation != null)
        {
            holdout = new(evaluation, eq);
            var s = holdout.Layout;
            if (s.Flops != r.Flops || s.Turns != r.Turns || s.PublicFlops != r.PublicFlops ||
                s.StrengthDraws != r.StrengthDraws || s.Signal != r.Signal)
                throw new ArgumentException("Replay requires identical private and public hand classifications.");
            HoldoutName = Runouts.CacheName(s.Flops, s.Samples, s.Seed, s.Turns, s.PublicFlops, s.StrengthDraws, s.Signal);
        }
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
        bool inPosition, int steps, CancellationToken cancel = default, RangeGrouping grouping = RangeGrouping.Table)
    {
        rules.Check();
        if (!(pot > 0 && behind > 0) || steps < 1 ||
            new[] { hero, opponent }.Any(a => a.Length != Classes || a.Any(p => !(p >= 0 && p <= 1))))
            throw new ArgumentException("Invalid replay.");
        var oop = inPosition ? opponent : hero;
        var ip = inPosition ? hero : opponent;
        // Choose the mapping on the original sample and original ranges once.
        // Neither seat learns that the audit later fixes one player's hand.
        var buckets = grouping == RangeGrouping.Table ? null :
            new RangeBuckets(rows.Layout, eq, oop, ip, thirdFold, rows, cancel, grouping);
        Postflop Game(Runouts.Indexed source) => new(new Joint(source.Layout, eq,
            oop, ip, thirdFold, source, buckets), rules, pot, behind);
        return Game(rows).Recall(rows.Layout, eq, hero, opponent, thirdFold, inPosition ? 1 : 0, steps, cancel,
            holdout == null ? null : Game(holdout));
    }
}

internal sealed partial class Postflop
{
    // Copy the response chosen on the training sample only. A best-response
    // traversal leaves counterfactual action values at every hero node, even
    // those the average hero strategy never reaches. Keep the old mix at
    // unobserved or completely tied states. Break partial ties by action order.
    private void CopyResponse(int seat, int street, Postflop from)
    {
        for (int k = 0; k < nodes.Count; ++k)
        {
            if (nodes[k].Actor != seat || nodes[k].Street != street) continue;
            var values = from.nodes[k].Policy.Value;
            var play = nodes[k].Policy.Play;
            for (int i = 0; i < play[0].Length; ++i)
            {
                bool tied = true;
                int best = 0;
                for (int a = 1; a < values.Length; ++a)
                {
                    if (values[a][i] != values[0][i]) tied = false;
                    if (values[a][i] > values[best][i]) best = a;
                }
                if (!tied)
                    for (int a = 0; a < values.Length; ++a) play[a][i] = a == best ? 1 : 0;
            }
        }
    }

    // Restore average play, then make both seats check this street and
    // later ones. Edge zero is check at every node with no outstanding bet.
    private void CheckFrom(int street, Postflop trained)
    {
        for (int k = 0; k < nodes.Count; ++k)
        {
            var n = nodes[k];
            if (n.Street < street || n.Edges[0].Folded != -1) n.Policy.SetPlay(trained.nodes[k].Policy.Play);
            else
                for (int a = 0; a < n.Policy.Count; ++a) Array.Fill(n.Policy.Play[a], a == 0 ? 1d : 0d);
        }
    }

    internal RecallReport Recall(Runouts data, Equity eq, double[] hero, double[] opponent,
        double[]? thirdFold, int seat, int steps, CancellationToken cancel, Postflop? evaluation)
    {
        var policies = new double[data.PublicFlops][][][];
        var solution = Solve(steps, byGroup: policies);
        double total = chance.Deals;
        var output = new double[ones.Length];

        RecallValue Replay(double weight, int hand = -1)
        {
            double check = 0, played = 0, best = 0;
            double testPlayed = 0, testResponse = 0;
            var betting = new double[chance.Streets.Length];
            var responding = new double[chance.Streets.Length];
            var byFlop = new double[policies.Length];
            for (group = 0; group < policies.Length; ++group)
            {
                cancel.ThrowIfCancellationRequested();
                // Expand the hero's learned mix onto all original private
                // observations. Replaying it must still give the same EV.
                var mapping = hand >= 0 && chance.Buckets is { } map ?
                    chance.Streets.Select(s => map.PolicyIndices(s, seat, hand, group)).ToArray() : null;
                for (int i = 0; i < nodes.Count; ++i)
                {
                    var n = nodes[i];
                    var learned = policies[group][i];
                    if (mapping == null || n.Actor != seat) n.Policy.SetPlay(learned);
                    else
                    {
                        var index = mapping[n.Street];
                        for (int a = 0; a < learned.Length; ++a)
                        for (int j = 0; j < index.Length; ++j) n.Policy.Play[a][j] = learned[a][index[j]];
                    }
                }
                // t is zero after training. The two traversals never update
                // regrets. Only the second maximizes over the hero's choices.
                Visit(root, seat, ones, ones, output, false);
                double value = output.Sum();
                Visit(root, seat, ones, ones, output, true);
                double optimal = output.Sum();
                if (evaluation is { } test)
                {
                    test.group = group;
                    for (int i = 0; i < nodes.Count; ++i) test.nodes[i].Policy.SetPlay(nodes[i].Policy.Play);
                    test.Visit(test.root, seat, ones, ones, output, false);
                    double baseline = output.Sum();
                    testPlayed += baseline;
                    // Permit a response on the last street, then the last
                    // two, etc. The opponent always plays the trained policy.
                    double previous = baseline;
                    for (int k = responding.Length - 1; k >= 0; --k)
                    {
                        test.CopyResponse(seat, k, this);
                        test.Visit(test.root, seat, ones, ones, output, false);
                        double response = output.Sum();
                        responding[k] += response - previous;
                        previous = response;
                    }
                    testResponse += previous;
                    // The other decomposition starts with checking through
                    // and permits one more street of betting at each step.
                    previous = baseline;
                    for (int k = betting.Length - 1; k >= 0; --k)
                    {
                        test.CheckFrom(k, this);
                        test.Visit(test.root, seat, ones, ones, output, false);
                        double passiveAtEnd = output.Sum();
                        betting[k] += previous - passiveAtEnd;
                        previous = passiveAtEnd;
                    }
                }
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
            if (evaluation != null && (Math.Abs(betting.Sum() + check - testPlayed) > 1e-5 ||
                Math.Abs(responding.Sum() + testPlayed - testResponse) > 1e-8))
                throw new InvalidOperationException("Street accounting error.");
            return new(weight, check, played, best, byFlop, evaluation == null ? null :
                new(testPlayed, testResponse, betting, responding));
        }

        var pooled = Replay(1);
        var hands = new RecallValue[Classes];
        var one = new double[Classes];
        for (int h = 0; h < Classes; ++h)
        {
            one[h] = 1;
            var buckets = chance.Buckets;
            chance.Recondition(data, eq, seat == 0 ? one : opponent, seat == 0 ? opponent : one, thirdFold, buckets, seat);
            evaluation?.chance.Recondition(data, eq, seat == 0 ? one : opponent, seat == 0 ? opponent : one, thirdFold, buckets, seat);
            hands[h] = Replay(hero[h] * chance.Deals / total, h);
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
        // For a different sample the response can lose. Only the unchanged
        // policy is required to agree with its hand-by-hand decomposition.
        if (pooled.Replay is { } test &&
            Math.Abs(hands.Sum(h => h.Weight * h.Replay!.Played) - test.Played) > 1e-7)
            throw new InvalidOperationException("Replay disagrees with the held-out game.");
        return new(pooled, hands, mean, solution.Gain,
            evaluation == null ? null : hands.Sum(h => h.Weight * h.Replay!.Response));
    }
}
