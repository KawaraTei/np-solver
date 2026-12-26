using System.Numerics;

namespace NpSolver;

using static BoardSampler;
using static Cards;

// Chance-sampled CFR+ on a flop / river game. Each seat observes its own
// flop cluster and, on the river, the cluster plus its river strength bin.
// A single bet is available on each street, with all live players responding.
internal sealed class ThreePostflop
{
    private readonly Rules rules;
    private readonly double pot, stack;
    private readonly int[] order;
    private readonly BoardSampler sampler;
    private readonly int flops;
    private readonly List<Decision> nodes = [];
    private readonly Decision root;
    private readonly record struct Triple(double A, double B, double C)
    {
        public double Get(int i) => i == 0 ? A : i == 1 ? B : C;
        public double Others(int i) => i == 0 ? B * C : i == 1 ? A * C : A * B;
        public Triple Scale(int i, double p) => i == 0 ? this with { A = A * p } :
            i == 1 ? this with { B = B * p } : this with { C = C * p };
        public static Triple Mix(Triple l, Triple r, double p) => new(
            l.A + p * (r.A - l.A), l.B + p * (r.B - l.B), l.C + p * (r.C - l.C));
    }

    private struct Info
    {
        public double Play, Left, Right, Delta, Weight, Sum, Total;
        public void Update(int step)
        {
            double w = Weight * step;
            Sum += w * Play;
            Total += w;
            Left = Math.Max(0, Left - Play * Delta);
            Right = Math.Max(0, Right + (1 - Play) * Delta);
            Play = Left + Right > 0 ? Right / (Left + Right) : .5;
            Delta = Weight = 0;
        }
    }

    private sealed class Decision(int actor, bool river, int live, int n)
    {
        public readonly int Actor = actor, Live = live;
        public readonly bool River = river;
        public readonly Info[] Strategy = new Info[n];
        public Decision Left = null!, Right = null!;
        public double Prize;
        public Triple Cost;
    }

    public ThreePostflop(ThreeBoards boards, Seat[] seats, double[][] ranges, Rules rules,
        double pot, double paid, int seed, int stream, FoldCondition? prior = null)
    {
        this.rules = rules;
        this.pot = pot;
        stack = rules.Stack - paid;
        flops = boards.Flops;
        sampler = new(boards, ranges, seed, stream, prior);
        order = Enumerable.Range(0, 3).OrderBy(i => ((int)seats[i] + 2) % 6).ToArray();
        root = Build(false, 7, 7, 0, [0, 0, 0], 0, false);
    }

    private Decision Build(bool river, int live, int waiting, int pos, double[] paid, double facing, bool bet)
    {
        double total = pot + paid.Sum();
        bool single = (live & (live - 1)) == 0;
        if (single || waiting == 0 && (river || facing == stack))
        {
            // No rake on a returned, unmatched bet.
            double matched = single ? total - (facing - paid.OrderDescending().Skip(1).First()) : total;
            return new(-1, river, live, 0) { Prize = total - rules.Fee(matched), Cost = new(paid[0], paid[1], paid[2]) };
        }
        if (waiting == 0) return Build(true, live, live, 0, paid, facing, false);
        while ((waiting & (1 << order[pos])) == 0) pos = (pos + 1) % 3;
        int actor = order[pos], bit = 1 << actor;
        var n = new Decision(actor, river, live, river ? flops * Runouts.Rivers : flops);
        nodes.Add(n);
        for (int i = 0; i < n.Strategy.Length; i++) n.Strategy[i].Play = .5;
        int next = (pos + 1) % 3;
        n.Left = Build(river, bet ? live ^ bit : live, waiting ^ bit, next, paid, facing, bet);
        double to = bet ? facing : Math.Min(stack, facing + (river ? .8 : .5) * total);
        var more = (double[])paid.Clone();
        more[actor] = to;
        n.Right = Build(river, live, (bet ? waiting : live) ^ bit, next, more, to, true);
        return n;
    }

    private static Triple Visit(Decision n, in Sample deal, Triple reach)
    {
        int i = n.Actor;
        if (i < 0)
        {
            int won = deal.Winners(n.Live);
            double prize = n.Prize / BitOperations.PopCount((uint)won);
            return new(((won & 1) == 0 ? 0 : prize) - n.Cost.A,
                       ((won & 2) == 0 ? 0 : prize) - n.Cost.B,
                       ((won & 4) == 0 ? 0 : prize) - n.Cost.C);
        }
        ref var info = ref n.Strategy[deal.State(i, n.River)];
        var left = Visit(n.Left, deal, reach.Scale(i, 1 - info.Play));
        var right = Visit(n.Right, deal, reach.Scale(i, info.Play));
        info.Delta += reach.Others(i) * (right.Get(i) - left.Get(i));
        info.Weight += reach.Get(i);
        return Triple.Mix(left, right, info.Play);
    }

    private static double Evaluate(Decision n, in Sample deal, int hero)
    {
        if (n.Actor < 0)
        {
            int winners = deal.Winners(n.Live);
            double won = (winners & (1 << hero)) == 0 ? 0 : n.Prize / BitOperations.PopCount((uint)winners);
            return won - n.Cost.Get(hero);
        }
        double p = n.Strategy[deal.State(n.Actor, n.River)].Play;
        if (p == 0) return Evaluate(n.Left, deal, hero);
        if (p == 1) return Evaluate(n.Right, deal, hero);
        double left = Evaluate(n.Left, deal, hero);
        return left + p * (Evaluate(n.Right, deal, hero) - left);
    }

    // Apply the policy on fresh deals for every hand (including hands outside
    // the range used for training). Estimate the increment over checkdown on
    // the very same board, reducing noise in the preflop value estimate.
    public double[][]? Solve(int steps, int batch, int draws, CancellationToken cancel)
    {
        for (int t = 1; t <= steps; t++)
        {
            cancel.ThrowIfCancellationRequested();
            int accepted = 0;
            for (int i = 0; i < batch; ++i)
                if (sampler.TryDraw(-1, 0, out var sample))
                {
                    Visit(root, sample, new(1, 1, 1));
                    accepted++;
                }
            if (accepted == 0) return null;
            foreach (var n in nodes)
                for (int i = 0; i < n.Strategy.Length; ++i) n.Strategy[i].Update(t);
        }
        foreach (var n in nodes)
            for (int i = 0; i < n.Strategy.Length; ++i)
            {
                ref var info = ref n.Strategy[i];
                if (info.Total > 0) info.Play = info.Sum / info.Total;
            }
        double check = pot - rules.Fee(pot);
        double[][] result = [new double[Classes], new double[Classes], new double[Classes]];
        for (int hero = 0; hero < 3; hero++)
        for (int h = 0; h < Classes; h++)
        {
            cancel.ThrowIfCancellationRequested();
            int count = 0;
            double sum = 0;
            for (int i = 0; i < draws; ++i)
            {
                if (!sampler.TryDraw(hero, h, out var sample)) break;
                int winners = sample.Winners(7);
                double won = (winners & (1 << hero)) == 0 ? 0 : check / BitOperations.PopCount((uint)winners);
                sum += Evaluate(root, sample, hero) - won;
                count++;
            }
            if (count > 0) result[hero][h] = sum / count;
        }
        return result;
    }
}
