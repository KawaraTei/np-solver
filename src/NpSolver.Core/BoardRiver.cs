using System.Runtime.Intrinsics;

namespace NpSolver;

public sealed partial class BoardGame
{
    private sealed class RiverBuffers(int width)
    {
        public readonly Vector256<double>[] Opponent = new Vector256<double>[width];
        public readonly Vector256<double>[] Mass = new Vector256<double>[width];
    }
    private readonly RiverBuffers? riverBuffers;

    // Last street, one bet size and no raise. A hero has one check/bet
    // decision and one fold/call decision. The opponent's four actions
    // differ in reach, but face exactly the same card removal and hand ranks.
    private void TrainRiver(Policy state, int bet, Showdown chance, int spent, int hero,
        double[] own, double[] opp, double[] output, Frame frame)
    {
        var nodes = state.Nodes;
        foreach (var node in nodes) node.RestoreBinaryPlay(false);
        var open = nodes[hero];
        var reply = nodes[2 + hero];
        var other = nodes[1 - hero].Play;
        var vsBet = nodes[3 - hero].Play;
        var weights = riverBuffers!.Opponent;
        for (int i = 0; i < opp.Length; i++)
        {
            double check = opp[i] * other[0][i];
            // BB can face a bet only after checking. BTN may face a lead.
            double facing = hero == 1 ? check : opp[i];
            weights[i] = Vector256.Create(check, opp[i] * other[1][i],
                facing * vsBet[0][i], facing * vsBet[1][i]);
        }

        double paid = spent / 100d, called = (spent + bet) / 100d;
        double before = pot + 2 * paid, after = pot + 2 * called;
        chance.RiverPayoffs(hero, weights, riverBuffers.Mass, paid, called,
            before - rules.Fee(before), after - rules.Fee(after), open.Value, reply.Value);

        var reach = own;
        if (hero == 0)
        {
            reach = frame.Scaled[hero];
            Weight(reach, own, open.Play[0], false);
        }
        var answer = frame.Scratch[hero];
        Weight(answer, reply.Play[0], reply.Value[0], false);
        Weight(answer, reply.Play[1], reply.Value[1], true);
        reply.DiscountedUpdate(reach, answer, step, stableTies:stableTies);
        // BB's check value includes facing a bet. For BTN the two
        // decisions are disjoint branches under BB's check and lead.
        if (hero == 0) Add(open.Value[0], answer);
        Weight(output, open.Play[0], open.Value[0], false);
        Weight(output, open.Play[1], open.Value[1], true);
        open.DiscountedUpdate(own, output, step, stableTies:stableTies);
        if (hero == 1) Add(output, answer);
    }
}

internal sealed partial class Showdown
{
    // Lanes: check, bet, fold to hero's bet, call hero's bet. Preserve the
    // exact accumulation order of Count and Difference in each lane.
    internal void RiverPayoffs(int hero, Vector256<double>[] reach, Vector256<double>[] mass,
        double paid, double called, double before, double after, double[][] open, double[][] reply)
    {
        Span<Vector256<double>> cards = stackalloc Vector256<double>[52];
        cards.Clear();
        var sum = Vector256<double>.Zero;
        foreach (var h in live[1 - hero])
        {
            var w = reach[h.Id];
            sum += w;
            cards[h.A] += w;
            cards[h.B] += w;
        }
        var zero = Vector256<double>.Zero;
        var cutoff = sum * 1e-13;
        foreach (var h in live[hero])
        {
            var p = sum - cards[h.A] - cards[h.B] + (h.Same >= 0 ? reach[h.Same] : zero);
            mass[h.Id] = Vector256.ConditionalSelect(Vector256.GreaterThan(p, cutoff), p, zero);
        }

        Array.Clear(open[0]);
        Array.Clear(open[1]);
        Array.Clear(reply[0]);
        Array.Clear(reply[1]);
        var half = Vector256.Create(before * .5, after * .5, 0, after * .5);
        var payoff = Vector256.Create(before * .5 - paid, after * .5 - called, before - paid, after * .5 - called);
        cards.Clear();
        sum = zero;
        foreach (var h in events![hero])
        {
            int i = h.Id;
            if (i < 0)
            {
                var w = reach[~i];
                cards[h.A] += w;
                cards[h.B] += w;
                sum += w;
            }
            else
            {
                var wins = sum - cards[h.A] - cards[h.B] + (h.Same >= 0 ? reach[h.Same] : zero);
                var m = mass[i];
                var diff = Vector256.Min(Vector256.Max(wins - m, -m), m);
                var values = half * diff + payoff * m;
                open[0][i] = values[0];
                open[1][i] = values[2] + values[3];
                reply[0][i] = -paid * m[1];
                reply[1][i] = values[1];
            }
        }
    }
}
