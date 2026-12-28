namespace NpSolver;

// Each street permits a bet and one raise. Joint chance weights apply only
// at terminals. A turn observation, when enabled, refines the flop bucket.
internal sealed partial class Postflop
{
    private sealed record Edge(Node? Child = null, int Folded = -1, double Matched = 0);

    private sealed class Node(int actor, int street, int n, int next, Edge[] edges)
    {
        public readonly int Actor = actor;
        public readonly int Street = street;
        public readonly Edge[] Edges = edges;
        public readonly Strategy Policy = new(edges.Length, n);
        public readonly double[] Scaled = new double[n], Temp = new double[n], Scratch = new double[n];
        // Buffers for the public chance transition, shared by sibling actions only.
        public readonly double[] LongHero = new double[next];
        public readonly double[] LongOpp = new double[next];
        public readonly double[] LongValue = new double[next];
    }

    private readonly Joint chance;
    private readonly Rules rules;
    private readonly double pot, stack;
    private readonly double[] flopBets;
    private readonly List<Node> nodes = [];
    private readonly Node root;
    private readonly double[] ones;
    private int t, group;

    public Postflop(Joint chance, Rules rules, double pot, double stack, int[]? flopPercent = null,
        BoardMenu[]? comparison = null)
    {
        this.chance = chance;
        this.rules = rules;
        this.pot = pot;
        this.stack = stack;
        flopBets = FlopAmounts(pot, stack, flopPercent);
        ones = Enumerable.Repeat(1d, chance.Streets[0].Width).ToArray();
        root = comparison == null ? Build(0, 0, 0, 0, 0) : MatchedTree(comparison);
    }

    internal static double[] FlopAmounts(double pot, double stack, int[]? percents)
    {
        if (percents == null) return [Math.Min(stack, pot * .5)];
        if (percents.Length is < 1 or > 4 || percents.Any(n => n is < 1 or > 500))
            throw new ArgumentException("Specify one to four flop sizes as percentages from 1 to 500.");
        return percents.Select(n => Math.Min(stack, Math.Max(1, n * pot / 100))).Distinct().Order().ToArray();
    }

    private Node Build(int street, int actor, double paid, double facing, int raises)
    {
        bool river = street == chance.Streets.Length - 1;
        List<Edge> edges = [];
        if (paid != facing) edges.Add(new(null, actor, paid));
        if (paid == facing && actor == 0) edges.Add(new(Build(street, 1, paid, facing, 0)));
        else if (river || facing == stack) edges.Add(new(null, -1, facing));
        else edges.Add(new(Build(street + 1, 0, facing, facing, 0)));
        if (street == 0 && paid == facing)
        {
            // Opening bet, before any postflop chips went in. This covers
            // the lead and the bet after a check. Raising remains 3x.
            foreach (double amount in flopBets)
                edges.Add(new(Build(0, 1 - actor, 0, amount, 1)));
        }
        else if (facing < stack && raises < 2)
        {
            double fraction = river ? .8 : .75;
            double more = paid == facing ? fraction * (pot + 2 * facing) : 2 * (facing - paid);
            double to = Math.Min(stack, facing + more);
            edges.Add(new(Build(street, 1 - actor, facing, to, raises + 1)));
        }
        var node = new Node(actor, street, chance.Streets[street].Count,
            river ? 0 : chance.Streets[street + 1].Count, edges.ToArray());
        nodes.Add(node);
        return node;
    }

    // A call's output is consumed before the arrays are returned. Never
    // reuse policies or regrets when changing ranges or bet sizes.
    internal static double Reprice(Runouts data, Equity eq, Rules rules, double pot, double stack,
        double[] oop, double[] ip, CallPayoff leaf, double blend, int steps, double[]? thirdFold = null,
        BoardMenu[]? comparison = null)
    {
        var buckets = data.Grouping == RangeGrouping.Table ? null :
            new RangeBuckets(data, eq, oop, ip, thirdFold, null, default, data.Grouping);
        if (data.Buffers.TryPop(out var slot))
        {
            slot.Chance.Recondition(data, eq, oop, ip, thirdFold, buckets);
            slot.Values.Clear();
        }
        else slot = (new Joint(data, eq, oop, ip, thirdFold, buckets: buckets), new ReturnTable(data.Cells));
        var game = new Postflop(slot.Chance, rules, pot, stack, comparison: comparison);
        double gain = game.Solve(steps, slot.Values).Gain;
        slot.Values.Apply(data, leaf, eq, blend, buckets);
        data.Buffers.Push(slot);
        return gain;
    }

    public (ReturnTable Values, double Gain) Solve(int steps, ReturnTable? values = null,
        double[][][][]? byGroup = null)
    {
        // Both seats know the public group. No information set or private
        // observation spans two groups. Working on one at a time keeps the
        // chance matrices and regret tables hot, even with concurrent trees.
        var output = new double[ones.Length];
        double[][] played = [new double[chance.Flops], new double[chance.Flops]];
        double[][] best = [new double[chance.Flops], new double[chance.Flops]];
        values ??= new ReturnTable(chance.River.Mass[0].Length);
        for (group = 0; group * ones.Length < chance.Flops; ++group)
        {
            if (steps >= 32) chance.River.Pack(group);
            if (group != 0)
                foreach (var n in nodes) n.Policy.Restart();
            for (t = 1; t <= steps; ++t)
            {
                Visit(root, 0, ones, ones, output, false);
                Visit(root, 1, ones, ones, output, false);
            }
            if (byGroup != null) byGroup[group] = new double[nodes.Count][][];
            for (int i = 0; i < nodes.Count; ++i)
            {
                var average = nodes[i].Policy.Average();
                nodes[i].Policy.SetPlay(average);
                if (byGroup != null) byGroup[group][i] = average;
            }
            t = 0;
            for (int hero = 0; hero < 2; ++hero)
            {
                Visit(root, hero, ones, ones, output, false);
                output.CopyTo(played[hero], group * ones.Length);
                Visit(root, hero, ones, ones, output, true);
                output.CopyTo(best[hero], group * ones.Length);
            }
            Export(root, ones, ones, values);
        }
        // Sum in the same order as a traversal of the entire tree.
        double gain = 0;
        var expected = new double[2];
        for (int hero = 0; hero < 2; ++hero)
        {
            expected[hero] = played[hero].Sum();
            gain -= expected[hero];
            gain += best[hero].Sum();
        }
        double oop = 0, ip = 0;
        for (int k = 0; k < values.Visits.Length; ++k)
        {
            if (Math.Abs(values.Visits[k] - 1) > 1e-9) throw new InvalidOperationException("Postflop path mass.");
            double m = chance.River.Mass[0][k], win = chance.River.Win[0][k];
            oop += m * values.Oop[k] + win * values.Pot[k];
            ip += m * values.Ip[k] + (m - win) * values.Pot[k];
        }
        if (Math.Abs(oop - expected[0]) + Math.Abs(ip - expected[1]) > 1e-7 || gain < -1e-7)
            throw new InvalidOperationException("Postflop export disagrees with traversal.");
        return (values, gain);
    }

    private static void Expand(double[] src, double[] dest, int blockSize)
    {
        int width = blockSize / src.Length;
        for (int i = 0; i < src.Length; ++i) Array.Fill(dest, src[i], i * width, width);
        // Identical reach before the new public card in every possible block.
        for (int i = blockSize; i < dest.Length; i += blockSize)
            Array.Copy(dest, 0, dest, i, blockSize);
    }

    private void Visit(Node n, int hero, double[] own, double[] opp, double[] output, bool best)
    {
        bool acting = n.Actor == hero;
        var s = n.Policy;
        Array.Fill(output, acting && best ? double.NegativeInfinity : 0);
        bool haveMass = false;
        for (int a = 0; a < s.Count; ++a)
        {
            var edge = n.Edges[a];
            var p = s.Play[a];
            var v = acting ? s.Value[a] : n.Temp;
            for (int i = 0; i < output.Length; i++) n.Scaled[i] = (acting ? own[i] : opp[i]) * p[i];
            var x = acting ? n.Scaled : own;
            var y = acting ? opp : n.Scaled;
            if (edge.Child == null)
            {
                var round = chance.Streets[n.Street];
                double matched = edge.Matched;
                double total = pot + 2 * matched;
                double won = total - rules.Fee(total);
                // At the acting player's decision fold and call face exactly
                // the same opponent reach. On the opponent's turn it changes.
                if (!haveMass) round.Multiply(hero, false, y, n.Scratch, group);
                haveMass = acting;
                if (edge.Folded == -1)
                {
                    round.Multiply(hero, true, y, v, group);
                    for (int i = 0; i < output.Length; i++) v[i] = v[i] * won - n.Scratch[i] * matched;
                }
                else
                {
                    double net = edge.Folded == hero ? -matched : won - matched;
                    for (int i = 0; i < output.Length; i++) v[i] = n.Scratch[i] * net;
                }
            }
            else if (edge.Child.Street == n.Street) Visit(edge.Child, hero, x, y, v, best);
            else
            {
                int blockSize = chance.Streets[edge.Child.Street].Width;
                Expand(x, n.LongHero, blockSize);
                Expand(y, n.LongOpp, blockSize);
                Visit(edge.Child, hero, n.LongHero, n.LongOpp, n.LongValue, best);
                Array.Clear(v);
                int width = blockSize / v.Length;
                for (int start = 0; start < n.LongValue.Length; start += blockSize)
                for (int i = 0; i < v.Length; i++)
                for (int j = 0; j < width; j++) v[i] += n.LongValue[start + i * width + j];
            }
            if (!acting)
                for (int i = 0; i < output.Length; i++) output[i] += v[i];
            else if (best)
                for (int i = 0; i < output.Length; i++) output[i] = Math.Max(output[i], v[i]);
            else
                for (int i = 0; i < output.Length; i++) output[i] += p[i] * v[i];
        }
        if (acting && t > 0)
        {
            if (chance.Streets.Length == 3) s.DiscountedUpdate(own, output, t);
            else s.Update(own, output, t);
        }
    }

    private void Export(Node n, double[] oop, double[] ip, ReturnTable output)
    {
        for (int a = 0; a < n.Edges.Length; ++a)
        {
            var edge = n.Edges[a];
            var p = n.Policy.Play[a];
            for (int i = 0; i < p.Length; i++) n.Scaled[i] = (n.Actor == 0 ? oop[i] : ip[i]) * p[i];
            var x = n.Actor == 0 ? n.Scaled : oop;
            var y = n.Actor == 0 ? ip : n.Scaled;
            if (edge.Child != null)
            {
                if (edge.Child.Street == n.Street) Export(edge.Child, x, y, output);
                else
                {
                    int blockSize = chance.Streets[edge.Child.Street].Width;
                    Expand(x, n.LongHero, blockSize);
                    Expand(y, n.LongOpp, blockSize);
                    Export(edge.Child, n.LongHero, n.LongOpp, output);
                }
                continue;
            }
            double total = pot + 2 * edge.Matched;
            double won = total - rules.Fee(total);
            double aNet = (edge.Folded == 1 ? won : 0) - edge.Matched;
            double bNet = (edge.Folded == 0 ? won : 0) - edge.Matched;
            int width = chance.River.Width;
            bool onRiver = n.Street == chance.Streets.Length - 1;
            int stride = onRiver ? 1 : width / x.Length;
            // Before the last card, a fold or all-in has the same action
            // probabilities for every possible public river observation.
            for (int r = 0; r < chance.River.Splits; ++r)
            for (int i = 0; i < width; ++i)
            {
                int start = onRiver ? r * width : 0;
                double xi = x[start + i / stride];
                int k = ((group * chance.River.Splits + r) * width + i) * width;
                for (int j = start; j < start + width / stride; ++j)
                {
                    double pxy = xi * y[j];
                    if (pxy == 0) { k += stride; continue; }
                    for (int end = k + stride; k < end; ++k)
                    {
                        output.Visits[k] += pxy;
                        output.Oop[k] += pxy * aNet;
                        output.Ip[k] += pxy * bNet;
                        if (edge.Folded == -1) output.Pot[k] += pxy * won;
                    }
                }
            }
        }
    }
}
