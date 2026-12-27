using System.Text.Json.Serialization;

namespace NpSolver;

// A controlled comparison may restrict only the first bet on the flop.
// Raises and the next betting round still use the same shared menu.
public sealed record FlopBets(int[] Lead, int[] Cbet, bool Jam);

// All amounts inside a betting round are centiblinds, including the
// effective stack and the amount both players have already matched.
public sealed record BoardMenu(int[] Bets, int[] RaisePot, bool Jam,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FlopBets? Flop = null)
{
    internal void Check()
    {
        static bool Valid(int[] v) => v is { Length: <= 4 } && v.All(t => t is >= 1 and <= 500)
            && v.Distinct().Count() == v.Length;
        if (!Valid(Bets) || !Valid(RaisePot) || Flop is not null && (!Valid(Flop.Lead) || !Valid(Flop.Cbet)))
            throw new ArgumentException("Invalid postflop percentages.");
    }
}

internal sealed class BettingRound
{
    internal sealed record Edge(string Move, int To, int? Child, int? Advance);
    internal sealed record Node(int Actor, int Paid, int Facing, Edge[] Edges);
    public readonly List<Node> Nodes = [];
    public readonly List<int> Matched = [];

    public BettingRound(int pot, int stack, BoardMenu menu, bool flop = false)
    {
        menu.Check();
        int Build(int actor, int paid, int facing, bool raised)
        {
            int id = Nodes.Count;
            var edges = new List<Edge>();
            Nodes.Add(null!);
            int? Advance()
            {
                if (facing == stack) return null;
                Matched.Add(facing);
                return Matched.Count - 1;
            }
            bool opening = paid == facing;
            if (opening)
                edges.Add(actor == 0 ? new("Check", 0, Build(1, 0, 0, false), null)
                    : new("Check", 0, null, Advance()));
            else
            {
                edges.Add(new("Fold", paid, null, null));
                edges.Add(new("Call", facing, null, Advance()));
            }

            if (facing < stack)
            {
                var amounts = new SortedSet<int>();
                // To = call to the current bet, then add a fraction of
                // the pot *after* that call. The min raise is one full bet.
                var custom = opening && flop ? menu.Flop : null;
                var bets = custom == null ? menu.Bets : actor == 0 ? custom.Lead : custom.Cbet;
                foreach (int pct in opening ? bets : raised ? [] : menu.RaisePot)
                {
                    int increment = checked(((pot + 2 * facing) * pct + 50) / 100);
                    int min = opening ? 100 : facing - paid;
                    amounts.Add(Math.Min(stack, facing + Math.Max(min, increment)));
                }
                if (custom?.Jam ?? menu.Jam) amounts.Add(stack);
                foreach (int to in amounts)
                    edges.Add(new(to == stack ? "Jam" : opening ? "Bet" : "Raise",
                        to, Build(1 - actor, facing, to, !opening), null));
            }
            Nodes[id] = new(actor, paid, facing, edges.ToArray());
            return id;
        }
        Build(0, 0, 0, false);
    }
}

public sealed record BoardAction(string Move, double To, int? Next, int? Advance, double Frequency,
    double[] Mix, double[] Ev);
public sealed record BoardDecision(int Actor, double Paid, double Facing, double Reach, double[] Mass,
    BoardAction[] Actions);
public sealed record BoardPass(double Pot, double Stack, double Reach, double[][] Ranges);
public sealed record BoardMeasure(double[] Ev, double[] Gain);
public sealed record BoardEquity(int[][] Combos, int FlopDeals, byte[] Flop, int TurnDeals, byte[] Turn)
{
    public static BoardEquity Build(string[] cards, double[][] ranges, double cutoff)
    {
        if (cards.Length != 4) throw new ArgumentException("Supply just the flop and example turn.");
        BoardCards.Mask(cards);
        var deals = new BoardDeals(cards[..3], ranges, cutoff);
        ulong mask = BoardCards.Mask(cards[..3]);
        int turn = Enumerable.Range(0, BoardCards.Card(cards[3])).Count(i => (mask & (1UL << i)) == 0);
        int rivers = deals.Draws - 1;
        // The two orders are equivalent for showdown; keep one count per pair.
        int flops = deals.Draws * rivers / 2;
        return new(Array.ConvertAll(deals.Ranges, r => Array.ConvertAll(r.Hands, BoardCards.ComboId)),
            flops, deals.Here.Counts(flops), rivers, deals.Next[turn].Counts(rivers));
    }
}
public sealed record BoardResult(int Iterations, double[] Ev, double[] Gain, double[] Removed,
    int[][] Combos, BoardDecision[] Nodes, BoardPass[] Continuations);

// One additional street of betting, with every legal public card and both
// players' private cards retained. On a known turn this reaches showdown.
// The example turn and river are supplied by the caller only AFTER solving.
public sealed class BoardGame
{
    private sealed class Policy(BettingRound graph, BoardRange[] ranges)
    {
        public readonly Strategy[] Nodes = graph.Nodes.Select(n => new Strategy(n.Edges.Length,
            ranges[n.Actor].Width)).ToArray();
        public void Average(bool final)
        {
            foreach (var s in Nodes) s.CopyAverageTo(final ? s.Play : s.Value);
        }
    }
    private sealed record Child(int Spent, BettingRound Graph, Policy[] States);
    private sealed class Frame(BoardRange[] ranges)
    {
        public readonly double[][] Scaled = Array.ConvertAll(ranges, r => new double[r.Width]);
        public readonly double[][] Scratch = Array.ConvertAll(ranges, r => new double[r.Width]);
        public readonly double[][] Mass = Array.ConvertAll(ranges, r => new double[r.Width]);
        public readonly double[][] Draw = Array.ConvertAll(ranges, r => new double[r.Width]);
    }

    private readonly double pot, stack;
    private readonly Rules rules;
    private readonly BoardDeals deals;
    private readonly BettingRound first;
    private readonly Policy policy;
    private readonly Child[] later;
    private readonly Frame[] frames;
    private int step;
    private enum Phase { Train, Measure, Final }
    private Phase phase;

    public BoardGame(string[] board, double[][] ranges, double pot, Rules rules, BoardMenu menu,
        double cutoff = 0)
    {
        rules.Check(postflop: true);
        stack = rules.Stack;
        static int Chips(double n) => n > 0 && n <= 10000 && Math.Abs(n * 100 - Math.Round(n * 100)) < 1e-7
            ? (int)Math.Round(n * 100) : throw new ArgumentException("Use exact 0.01bb amounts.");
        first = new BettingRound(Chips(pot), Chips(stack), menu, board.Length == 3);
        this.pot = pot;
        this.rules = rules;
        deals = new BoardDeals(board, ranges, cutoff);
        var hands = deals.Ranges;
        policy = new Policy(first, hands);
        later = board.Length == 5 ? [] : first.Matched.Select(spent =>
        {
            var graph = new BettingRound(Chips(pot) + 2 * spent, Chips(stack) - spent, menu);
            return new Child(spent, graph, Array.ConvertAll(deals.Next, _ => new Policy(graph, hands)));
        }).ToArray();
        frames = Enumerable.Range(0, 12).Select(_ => new Frame(hands)).ToArray();
    }

    public void Train(int iterations, CancellationToken cancel = default)
    {
        if (phase != Phase.Train || iterations < 1) throw new InvalidOperationException("Invalid board training.");
        for (int i = 0; i < iterations; ++i)
        {
            cancel.ThrowIfCancellationRequested();
            ++step;
            Run(0, false);
            Run(1, false);
        }
    }

    private double Run(int hero, bool best)
    {
        var own = deals.Ranges[hero].Weights;
        var opp = deals.Ranges[1 - hero].Weights;
        var output = new double[own.Length];
        Visit(first, policy, 0, deals.Here, 0, 0, hero, own, opp, output, best);
        return Dot(own, output) / deals.Mass;
    }

    private static double Dot(double[] x, double[] y)
    {
        double sum = 0;
        for (int i = 0; i < x.Length; ++i) sum += x[i] * y[i];
        return sum;
    }

    private void Visit(BettingRound graph, Policy state, int id, Showdown chance, int spent, int depth,
        int hero, double[] own, double[] opp, double[] output, bool best)
    {
        var node = graph.Nodes[id];
        var s = state.Nodes[id];
        var frame = frames[depth];
        bool acting = node.Actor == hero;
        var scaled = frame.Scaled[node.Actor];
        var mass = frame.Mass[hero];
        bool counted = false;
        Array.Fill(output, acting && best ? double.NegativeInfinity : 0);
        for (int a = 0; a < node.Edges.Length; a++)
        {
            var e = node.Edges[a];
            var p = phase == Phase.Measure ? s.Value[a] : s.Play[a];
            var value = acting && phase != Phase.Measure ? s.Value[a] : frame.Scratch[hero];
            bool deal = e.Advance != null && graph == first && later.Length != 0;
            if (!acting || e.Child != null || deal)
            {
                var weights = acting ? own : opp;
                for (int i = 0; i < weights.Length; i++) scaled[i] = weights[i] * p[i];
            }
            var x = acting ? scaled : own;
            var y = acting ? opp : scaled;
            if (e.Child is int next)
                Visit(graph, state, next, chance, spent, depth + 1, hero, x, y, value, best);
            else if (deal)
            {
                var child = later[e.Advance!.Value];
                var tmp = frame.Draw[hero];
                Array.Clear(value);
                for (int c = 0; c < deals.Next.Length; c++)
                {
                    Visit(child.Graph, child.States[c], 0, deals.Next[c], child.Spent, depth + 1, hero, x, y, tmp, best);
                    for (int i = 0; i < tmp.Length; i++) value[i] += tmp[i];
                }
                // A fixed, compatible pair blocks four more public cards.
                for (int i = 0; i < value.Length; ++i) value[i] /= deals.Draws;
            }
            else
            {
                if (!counted) chance.Count(hero, y, mass);
                counted = acting;
                double matched = (spent + e.To) / 100d, total = pot + 2 * matched;
                double prize = total - rules.Fee(total);
                if (e.Move == "Fold")
                {
                    double payoff = acting ? -matched : prize - matched;
                    for (int i = 0; i < value.Length; i++) value[i] = payoff * mass[i];
                }
                else
                {
                    chance.Difference(hero, y, mass, value);
                    double half = prize * .5;
                    for (int i = 0; i < value.Length; i++)
                        value[i] = half * value[i] + (half - matched) * mass[i];
                }
            }

            if (!acting) for (int i = 0; i < output.Length; i++) output[i] += value[i];
            else if (best) for (int i = 0; i < output.Length; i++) output[i] = Math.Max(output[i], value[i]);
            else for (int i = 0; i < output.Length; i++) output[i] += p[i] * value[i];
        }
        if (acting && phase == Phase.Train) s.DiscountedUpdate(own, output, step);
    }

    // During a probe the unused value matrices hold the average policies.
    // Regrets, reach averages and the current play remain bit-for-bit intact.
    public BoardMeasure Measure() => Evaluate(false);

    private BoardMeasure Evaluate(bool final)
    {
        if (phase != Phase.Train || step == 0) throw new InvalidOperationException("Train a fresh board game first.");
        phase = final ? Phase.Final : Phase.Measure;
        policy.Average(final);
        foreach (var child in later) foreach (var state in child.States) state.Average(final);
        double[] best = [Run(0, true), Run(1, true)];
        // The last two traversals retain the values under the average policies.
        double[] value = [Run(0, false), Run(1, false)];
        double[] gain = [best[0] - value[0], best[1] - value[1]];
        if (gain.Any(g => !(g >= -1e-7)) || value.Sum() > pot + 1e-6 ||
            value.Sum() < pot - rules.Cap - 1e-6)
            throw new InvalidOperationException("Board value, rake or best response is inconsistent.");
        if (!final) phase = Phase.Train;
        return new(value, gain);
    }

    public BoardResult Finish()
    {
        var (value, gain) = Evaluate(true);
        var rows = new BoardDecision[first.Nodes.Count];
        var passes = new BoardPass[later.Length];
        void Record(int id, double[][] weights)
        {
            var n = first.Nodes[id];
            int seat = n.Actor;
            var own = weights[seat];
            var mass = new double[own.Length];
            deals.Here.Count(seat, weights[1-seat], mass);
            double reach = Dot(own,mass) / deals.Mass;
            var strategy = policy.Nodes[id];
            var actions = new BoardAction[n.Edges.Length];
            for (int i = 0; i < actions.Length; i++)
            {
                var edge = n.Edges[i];
                var p = strategy.Play[i];
                var scaled = new double[own.Length];
                var ev = new double[own.Length];
                for (int h = 0; h < scaled.Length; ++h)
                {
                    scaled[h] = own[h] * p[h];
                    if (mass[h] > 0) ev[h] = strategy.Value[i][h] / mass[h] + n.Paid / 100d;
                }
                double freq = reach > 0 ? Dot(scaled, mass) / (reach * deals.Mass) : 0;
                int? advance = later.Length == 0 ? null : edge.Advance;
                actions[i] = new BoardAction(edge.Move, edge.To / 100d, edge.Child, advance, freq, p, ev);
                if (edge.Child == null && advance == null) continue;

                var updated = (double[][])weights.Clone();
                updated[seat] = scaled;
                if (edge.Child is int next) Record(next, updated);
                else
                {
                    var raw = new double[2][];
                    for (int s = 0; s < 2; ++s)
                    {
                        raw[s] = new double[Cards.Pairs];
                        var hands = deals.Ranges[s].Hands;
                        for (int j = 0; j < hands.Length; j++)
                            raw[s][BoardCards.ComboId(hands[j])] = updated[s][j];
                    }
                    double add = edge.To / 100d;
                    passes[advance!.Value] = new BoardPass(pot + 2 * add, stack - add, reach * freq, raw);
                }
            }
            for (int i = 0; i < mass.Length; i++) mass[i] *= own[i] / deals.Mass;
            rows[id] = new BoardDecision(seat, n.Paid / 100d, n.Facing / 100d, reach, mass, actions);
        }
        Record(0, Array.ConvertAll(deals.Ranges, r => r.Weights));
        return new BoardResult(step, value, gain, Array.ConvertAll(deals.Ranges, r => r.Removed),
            Array.ConvertAll(deals.Ranges, r => Array.ConvertAll(r.Hands, BoardCards.ComboId)), rows, passes);
    }
}
