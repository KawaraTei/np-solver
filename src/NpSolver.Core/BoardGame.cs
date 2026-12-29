using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using System.Text.Json.Serialization;

namespace NpSolver;

// A controlled comparison may restrict only the first bet on the flop.
// Raises and the next betting round still use the same shared menu.
public sealed record FlopBets(int[] Lead, int[] Cbet, bool Jam);
public sealed record BoardHorizon(BoardMenu Turn, BoardMenu? River);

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
    public readonly bool SingleBet;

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
        // A forced check, a second size or a raise uses the generic traversal.
        SingleBet = Nodes.Count == 4 &&
            Nodes[0].Edges is [{ Move: "Check", Child: 1 }, { Move: "Bet" or "Jam", Child: 3 }] &&
            Nodes[1].Edges is [{ Move: "Check" }, { Move: "Bet" or "Jam", Child: 2 }] &&
            Nodes[0].Edges[1].To == Nodes[1].Edges[1].To &&
            Nodes[2].Edges is [{ Move: "Fold" }, { Move: "Call" }] &&
            Nodes[3].Edges is [{ Move: "Fold" }, { Move: "Call" }];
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

// By default one additional street of betting, with every legal public
// card and both players' private cards retained. A reduced flop game can
// instead branch to every ordered turn/river and play a final bet.
// The example turn and river are supplied by the caller only AFTER solving.
public sealed partial class BoardGame
{
    private sealed class Policy(BettingRound graph, BoardRange[] ranges, Policy? scratch = null)
    {
        public readonly Strategy[] Nodes = graph.Nodes.Select((n,i) => new Strategy(n.Edges.Length,
            ranges[n.Actor].Width, scratch?.Nodes[i])).ToArray();
        public void Average(bool final)
        {
            foreach (var s in Nodes) s.CopyAverageTo(final ? s.Play : s.Value);
        }
    }
    private sealed record Child(int Spent, BettingRound Graph, Policy[] States, Child[]? Rivers = null);
    private sealed class Frame(BoardRange[] ranges)
    {
        public readonly double[][] Scaled = Array.ConvertAll(ranges, r => new double[r.Width]);
        public readonly double[][] Scratch = Array.ConvertAll(ranges, r => new double[r.Width]);
        public readonly double[][] Mass = Array.ConvertAll(ranges, r => new double[r.Width]);
        public readonly double[][] Draw = Array.ConvertAll(ranges, r => new double[r.Width]);
    }

    private readonly double pot, stack;
    private readonly bool stableTies;
    private readonly Rules rules;
    private readonly BoardDeals deals;
    private readonly BettingRound first;
    private readonly Policy policy;
    private readonly Child[] later;
    private readonly Frame[] frames;
    // Otherwise the index of the first public draw, needed for river removal.
    private const int BeforeDraw = -1, AfterSecondDraw = -2;
    private int step;
    private enum Phase { Train, Measure, Snapshot, Final, Restoring }
    private Phase phase;

    public BoardGame(string[] board, double[][] ranges, double pot, Rules rules, BoardMenu menu,
        double cutoff = 0, BoardHorizon? horizon = null, bool stableTies = false)
    {
        rules.Check(postflop: true);
        this.stableTies = stableTies || horizon != null;
        stack = rules.Stack;
        static int Chips(double n) => n > 0 && n <= 10000 && Math.Abs(n * 100 - Math.Round(n * 100)) < 1e-7
            ? (int)Math.Round(n * 100) : throw new ArgumentException("Use exact 0.01bb amounts.");
        if (horizon != null && board.Length != 3) throw new ArgumentException("A horizon comparison starts on the flop.");
        first = new BettingRound(Chips(pot), Chips(stack), menu, board.Length == 3);
        this.pot = pot;
        this.rules = rules;
        deals = new BoardDeals(board, ranges, cutoff, horizon?.River != null);
        var hands = deals.Ranges;
        policy = new Policy(first, hands);
        if (horizon?.River != null && Vector256.IsHardwareAccelerated)
            riverBuffers = new RiverBuffers(Math.Max(hands[0].Width, hands[1].Width));
        Child LastRound(int total)
        {
            var graph = new BettingRound(Chips(pot) + 2 * total, Chips(stack) - total, horizon!.River!);
            if (graph.Nodes.Any(n => n.Edges.Length > 2))
                throw new ArgumentException("The last round must be binary for the horizon comparison.");
            var scratch = new Policy(graph, hands);
            int count = deals.Next.Length * deals.Rivers[0].Length;
            var states = new Policy[count];
            for (int i = 0; i < count; i++) states[i] = new Policy(graph, hands, scratch);
            return new Child(total, graph, states);
        }
        later = board.Length == 5 ? [] : first.Matched.Select(spent =>
        {
            var graph = new BettingRound(Chips(pot) + 2 * spent, Chips(stack) - spent, horizon?.Turn ?? menu);
            var rivers = horizon?.River == null ? null : graph.Matched.Select(x => LastRound(spent + x)).ToArray();
            return new Child(spent, graph, Array.ConvertAll(deals.Next, _ => new Policy(graph, hands)), rivers);
        }).ToArray();
        frames = Enumerable.Range(0, horizon?.River == null ? 12 : 16).Select(_ => new Frame(hands)).ToArray();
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
        Visit(first, policy, 0, deals.Here, 0, 0, hero, own, opp, output, best, later, BeforeDraw);
        return Dot(own, output) / deals.Mass;
    }

    private static double Dot(double[] x, double[] y)
    {
        double sum = 0;
        for (int i = 0; i < x.Length; ++i) sum += x[i] * y[i];
        return sum;
    }

    // BoardRange pads every hand buffer to a multiple of eight. Only
    // operate across hands: summing deals or actions in a different order
    // can change the policies of hands that are nearly indifferent.
    private static Span<Vector512<double>> Vectors(double[] row) =>
        MemoryMarshal.Cast<double, Vector512<double>>(row.AsSpan());

    private static void Add(double[] dst, double[] src)
    {
        if (Vector512.IsHardwareAccelerated)
        {
            var d = Vectors(dst);
            var s = Vectors(src);
            for (int i = 0; i < d.Length; i++) d[i] += s[i];
        }
        else for (int i = 0; i < dst.Length; i++) dst[i] += src[i];
    }

    private static void Weight(double[] dst, double[] hand, double[] play, bool accumulate)
    {
        if (Vector512.IsHardwareAccelerated)
        {
            var d = Vectors(dst);
            var v = Vectors(hand);
            var p = Vectors(play);
            if (accumulate) for (int i = 0; i < d.Length; i++) d[i] += v[i] * p[i];
            else for (int i = 0; i < d.Length; i++) d[i] = v[i] * p[i];
        }
        else if (accumulate) for (int i = 0; i < dst.Length; i++) dst[i] += hand[i] * play[i];
        else for (int i = 0; i < dst.Length; i++) dst[i] = hand[i] * play[i];
    }

    private static void Settle(double[] value, double[] mass, double half, double payoff)
    {
        if (Vector512.IsHardwareAccelerated)
        {
            var v = Vectors(value);
            var m = Vectors(mass);
            if (half == 0) for (int i = 0; i < v.Length; i++) v[i] = payoff * m[i];
            else for (int i = 0; i < v.Length; i++) v[i] = half * v[i] + payoff * m[i];
        }
        else if (half == 0) for (int i = 0; i < value.Length; i++) value[i] = payoff * mass[i];
        else for (int i = 0; i < value.Length; i++) value[i] = half * value[i] + payoff * mass[i];
    }

    private void Visit(BettingRound graph, Policy state, int id, Showdown chance, int spent, int depth,
        int hero, double[] own, double[] opp, double[] output, bool best, Child[]? children, int turn)
    {
        if (turn == AfterSecondDraw && id == 0 && phase == Phase.Train && riverBuffers != null && graph.SingleBet)
        {
            TrainRiver(state, graph.Nodes[0].Edges[1].To, chance, spent, hero, own, opp, output, frames[depth]);
            return;
        }
        var node = graph.Nodes[id];
        var s = state.Nodes[id];
        bool last = turn == AfterSecondDraw;
        if (last) s.RestoreBinaryPlay(phase != Phase.Train);
        bool readValue = !last && (phase == Phase.Measure || phase == Phase.Snapshot && graph != first);
        var frame = frames[depth];
        bool acting = node.Actor == hero;
        bool maximize = acting && best && !(graph == first && fixedFlop?[id] == true);
        var scaled = frame.Scaled[node.Actor];
        var mass = frame.Mass[hero];
        bool counted = false;
        Array.Fill(output, maximize ? double.NegativeInfinity : 0);
        for (int a = 0; a < node.Edges.Length; a++)
        {
            var e = node.Edges[a];
            var p = readValue ? s.Value[a] : s.Play[a];
            // A best response needs only opponent reach. The hero can have
            // extra hands that were never in the trained strategy.
            var value = acting && !readValue && !best ? s.Value[a] : frame.Scratch[hero];
            bool deal = e.Advance != null && children is { Length: > 0 };
            if (!acting || (!best && (e.Child != null || deal)))
                Weight(scaled, acting ? own : opp, p, false);
            var x = acting ? scaled : own;
            var y = acting ? opp : scaled;
            if (e.Child is int next)
                Visit(graph, state, next, chance, spent, depth + 1, hero, x, y, value, best, children, turn);
            else if (deal)
            {
                var child = children![e.Advance!.Value];
                var tmp = frame.Draw[hero];
                var nextDeals = turn == BeforeDraw ? deals.Next : deals.Rivers[turn];
                int offset = turn == BeforeDraw ? 0 : turn * nextDeals.Length;
                Array.Clear(value);
                for (int c = 0; c < nextDeals.Length; c++)
                {
                    Visit(child.Graph, child.States[offset + c], 0, nextDeals[c], child.Spent, depth + 1, hero,
                        x, y, tmp, best, child.Rivers, turn == BeforeDraw ? c : AfterSecondDraw);
                    Add(value, tmp);
                }
                // A fixed, compatible pair blocks four more public cards.
                for (int i = 0; i < value.Length; ++i) value[i] /= nextDeals.Length - 4;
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
                    Settle(value, mass, 0, payoff);
                }
                else
                {
                    chance.Difference(hero, y, mass, value);
                    double half = prize * .5;
                    Settle(value, mass, half, half - matched);
                }
            }

            if (!acting) Add(output, value);
            else if (maximize) for (int i = 0; i < output.Length; i++) output[i] = Math.Max(output[i], value[i]);
            else Weight(output, p, value, true);
        }
        if (acting && phase == Phase.Train && !(graph == first && fixedFlop?[id] == true))
            s.DiscountedUpdate(own, output, step, stableTies:stableTies);
    }

    // During a probe the unused value matrices hold the average policies.
    // Regrets, reach averages and the current play remain bit-for-bit intact.
    public BoardMeasure Measure() => Evaluate(Phase.Measure);

    private BoardMeasure Evaluate(Phase mode)
    {
        if (phase != Phase.Train || step == 0) throw new InvalidOperationException("Train a fresh board game first.");
        phase = mode;
        policy.Average(mode != Phase.Measure);
        foreach (var child in later) foreach (var state in child.States) state.Average(mode == Phase.Final);
        double[] best = [Run(0, true), Run(1, true)];
        // The last two traversals retain the values under the average policies.
        double[] value = [Run(0, false), Run(1, false)];
        double[] gain = [best[0] - value[0], best[1] - value[1]];
        if (gain.Any(g => !(g >= -1e-7)) || value.Sum() > pot + 1e-6 ||
            value.Sum() < pot - rules.Cap - 1e-6)
            throw new InvalidOperationException("Board value, rake or best response is inconsistent.");
        if (mode == Phase.Measure) phase = Phase.Train;
        return new(value, gain);
    }

    public BoardResult Finish() => Record(Evaluate(Phase.Final));

    // Keep the root action values as well as both response gains for the
    // comparison. The larger continuation policies stay in their buffers.
    public BoardResult Snapshot()
    {
        var plays = Array.ConvertAll(policy.Nodes, n => Array.ConvertAll(n.Play, a => (double[])a.Clone()));
        var result = Record(Evaluate(Phase.Snapshot));
        for (int i = 0; i < plays.Length; i++) policy.Nodes[i].SetPlay(plays[i]);
        phase = Phase.Train;
        return result;
    }

    private BoardResult Record(BoardMeasure measurement)
    {
        var (value, gain) = measurement;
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
                // Restoring live play after a snapshot must not replace its
                // averaged combo frequencies with the final iteration.
                var mix = phase == Phase.Snapshot ? (double[])p.Clone() : p;
                actions[i] = new BoardAction(edge.Move, edge.To / 100d, edge.Child, advance, freq, mix, ev);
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
