namespace NpSolver;

using static Runouts;

// Two decision streets. Turn and river are dealt together. Both players can check,
// bet, raise once, fold or call. Joint chance weights are applied only at terminals.
internal sealed class Postflop
{
    private sealed record Edge(Node? Child = null, int Folded = -1, double Matched = 0);

    private sealed class Node(int actor, bool river, int n, Edge[] edges)
    {
        public readonly int Actor = actor;
        public readonly bool River = river;
        public readonly Edge[] Edges = edges;
        public readonly Strategy Policy = new(edges.Length, n);
        public readonly double[] Scaled = new double[n], Temp = new double[n], Scratch = new double[n];
        // Buffers for the public chance transition, shared by sibling actions only.
        public readonly double[] LongHero = river ? [] : new double[n * Rivers];
        public readonly double[] LongOpp = river ? [] : new double[n * Rivers];
        public readonly double[] LongValue = river ? [] : new double[n * Rivers];
    }

    private readonly Joint chance;
    private readonly Rules rules;
    private readonly double pot, stack;
    private readonly List<Node> nodes = [];
    private readonly Node root;
    private readonly double[] ones;
    private int t;

    public Postflop(Joint chance, Rules rules, double pot, double stack)
    {
        this.chance = chance;
        this.rules = rules;
        this.pot = pot;
        this.stack = stack;
        ones = Enumerable.Repeat(1d, chance.Flops).ToArray();
        root = Build(false, 0, 0, 0, 0);
    }

    private Node Build(bool river, int actor, double paid, double facing, int raises)
    {
        List<Edge> edges = [];
        if (paid != facing) edges.Add(new(null, actor, paid));
        if (paid == facing && actor == 0) edges.Add(new(Build(river, 1, paid, facing, 0)));
        else if (river || facing == stack) edges.Add(new(null, -1, facing));
        else edges.Add(new(Build(true, 0, facing, facing, 0)));
        if (facing < stack && raises < 2)
        {
            double more = paid == facing ? (river ? .8 : .5) * (pot + 2 * facing) : 2 * (facing - paid);
            double to = Math.Min(stack, facing + more);
            edges.Add(new(Build(river, 1 - actor, facing, to, raises + 1)));
        }
        var node = new Node(actor, river, river ? chance.States : chance.Flops, edges.ToArray());
        nodes.Add(node);
        return node;
    }

    public (ReturnTable Values, double Gain) Solve(int steps)
    {
        var output = new double[chance.Flops];
        for (t = 1; t <= steps; ++t)
        {
            Visit(root, 0, ones, ones, output, false);
            Visit(root, 1, ones, ones, output, false);
        }
        foreach (var n in nodes) n.Policy.SetPlay(n.Policy.Average());
        t = 0;
        double gain = 0;
        var expected = new double[2];
        for (int hero = 0; hero < 2; ++hero)
        {
            Visit(root, hero, ones, ones, output, false);
            expected[hero] = output.Sum();
            gain -= expected[hero];
            Visit(root, hero, ones, ones, output, true);
            gain += output.Sum();
        }
        var values = new ReturnTable(chance.States);
        Export(root, ones, ones, values);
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

    private static void Expand(double[] src, double[] dest)
    {
        for (int i = 0; i < src.Length; ++i) Array.Fill(dest, src[i], i * Rivers, Rivers);
    }

    private void Visit(Node n, int hero, double[] own, double[] opp, double[] output, bool best)
    {
        bool acting = n.Actor == hero;
        var s = n.Policy;
        Array.Fill(output, acting && best ? double.NegativeInfinity : 0);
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
                var round = n.River ? chance.River : chance.Flop;
                double matched = edge.Matched;
                double total = pot + 2 * matched;
                double won = total - rules.Fee(total);
                Maths.Product(round.Mass[hero], y, v);
                if (edge.Folded == -1)
                {
                    Maths.Product(round.Win[hero], y, n.Scratch);
                    for (int i = 0; i < output.Length; i++) v[i] = n.Scratch[i] * won - v[i] * matched;
                }
                else
                {
                    double net = edge.Folded == hero ? -matched : won - matched;
                    for (int i = 0; i < output.Length; i++) v[i] *= net;
                }
            }
            else if (edge.Child.River == n.River) Visit(edge.Child, hero, x, y, v, best);
            else
            {
                Expand(x, n.LongHero);
                Expand(y, n.LongOpp);
                Visit(edge.Child, hero, n.LongHero, n.LongOpp, n.LongValue, best);
                Array.Clear(v);
                for (int i = 0; i < n.LongValue.Length; i++) v[i / Rivers] += n.LongValue[i];
            }
            if (!acting)
                for (int i = 0; i < output.Length; i++) output[i] += v[i];
            else if (best)
                for (int i = 0; i < output.Length; i++) output[i] = Math.Max(output[i], v[i]);
            else
                for (int i = 0; i < output.Length; i++) output[i] += p[i] * v[i];
        }
        if (acting && t > 0) s.Update(own, output, t);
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
                if (edge.Child.River == n.River) Export(edge.Child, x, y, output);
                else
                {
                    Expand(x, n.LongHero);
                    Expand(y, n.LongOpp);
                    Export(edge.Child, n.LongHero, n.LongOpp, output);
                }
                continue;
            }
            double total = pot + 2 * edge.Matched;
            double won = total - rules.Fee(total);
            double aNet = (edge.Folded == 1 ? won : 0) - edge.Matched;
            double bNet = (edge.Folded == 0 ? won : 0) - edge.Matched;
            for (int i = 0; i < chance.States; ++i)
            for (int j = 0; j < chance.States; ++j)
            {
                double pxy = n.River ? x[i] * y[j] : x[i / Rivers] * y[j / Rivers];
                int k = i * chance.States + j;
                output.Visits[k] += pxy;
                output.Oop[k] += pxy * aNet;
                output.Ip[k] += pxy * bNet;
                if (edge.Folded == -1) output.Pot[k] += pxy * won;
            }
        }
    }
}
