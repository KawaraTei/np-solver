namespace NpSolver;

// Each street permits a bet and one raise. Joint chance weights apply only
// at terminals. A turn observation, when enabled, refines the flop bucket.
internal sealed class Postflop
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
        root = Build(0, 0, 0, 0, 0);
    }

    private Node Build(int street, int actor, double paid, double facing, int raises)
    {
        bool river = street == chance.Streets.Length - 1;
        List<Edge> edges = [];
        if (paid != facing) edges.Add(new(null, actor, paid));
        if (paid == facing && actor == 0) edges.Add(new(Build(street, 1, paid, facing, 0)));
        else if (river || facing == stack) edges.Add(new(null, -1, facing));
        else edges.Add(new(Build(street + 1, 0, facing, facing, 0)));
        if (facing < stack && raises < 2)
        {
            double fraction = river ? .8 : street == 0 ? .5 : .75;
            double more = paid == facing ? fraction * (pot + 2 * facing) : 2 * (facing - paid);
            double to = Math.Min(stack, facing + more);
            edges.Add(new(Build(street, 1 - actor, facing, to, raises + 1)));
        }
        var node = new Node(actor, street, chance.Streets[street].Size,
            river ? 0 : chance.Streets[street + 1].Size, edges.ToArray());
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
        var values = new ReturnTable(chance.River.Mass[0].Length);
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
        int width = dest.Length / src.Length;
        for (int i = 0; i < src.Length; ++i) Array.Fill(dest, src[i], i * width, width);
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
                if (!haveMass) Maths.Product(round.Mass[hero], y, n.Scratch, round.Width);
                haveMass = acting;
                if (edge.Folded == -1)
                {
                    Maths.Product(round.Win[hero], y, v, round.Width);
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
                Expand(x, n.LongHero);
                Expand(y, n.LongOpp);
                Visit(edge.Child, hero, n.LongHero, n.LongOpp, n.LongValue, best);
                Array.Clear(v);
                int width = n.LongValue.Length / v.Length;
                for (int i = 0; i < v.Length; i++)
                for (int j = 0; j < width; j++) v[i] += n.LongValue[i * width + j];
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
            int stride = chance.States / x.Length;
            int width = chance.River.Width, nHands = width / stride;
            for (int i = 0; i < chance.States; ++i)
            {
                double xi = x[i / stride];
                int k = i * width, start = i / width * nHands;
                for (int j = start; j < start + nHands; ++j)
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
