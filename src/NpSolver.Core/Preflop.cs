namespace NpSolver;

using static Cards;
using static Maths;

public enum Seat { UTG, HJ, CO, BTN, SB, BB }

public static class Position
{
    public static double Blind(this Seat seat) => seat switch { Seat.SB => .5, Seat.BB => 1, _ => 0 };
    private static int PostflopOrder(this Seat s) => ((int)s + 2) % 6;
    public static bool IsIpTo(this Seat s, Seat other) => s.PostflopOrder() > other.PostflopOrder();
}

public sealed record DirectLine(Seat Opener, Seat Defender, double ThreeBet, double? FourBet = null);
public sealed record DirectSizes(int Stack, DirectLine[] Lines);
public sealed record Sizing(double[] Opens, double ThreeIp, double ThreeSb, double ThreeBb, double FourIp, double FourOop,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    double? SbIsolation = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    DirectSizes? Direct = null)
{
    // A direct line has no caller between the open and the 3-bet, or between
    // the 3-bet and the opener's reply. Other lines use the usual multiplier.
    internal double Reraise(double stack, Seat opener, Seat? defender, int level, double facing,
        double mult, double minimum)
    {
        if (defender != null && Direct?.Stack == stack &&
            Direct.Lines.FirstOrDefault(l => l.Opener == opener && l.Defender == defender) is { } line)
        {
            if (level == 2) return line.ThreeBet;
            if (level == 3 && line.FourBet is { } four) return four;
        }
        return Math.Max(minimum, Math.Round(facing * mult, 1, MidpointRounding.AwayFromZero));
    }

    public void Check()
    {
        if (Opens is not { Length: 5 } || Opens.Any(x => !(x is >= 2 and <= 1000)) ||
            SbIsolation is not (null or >= 2 and <= 1000) ||
            new[] { ThreeIp, ThreeSb, ThreeBb, FourIp, FourOop }.Any(x => !(x is >= 2 and <= 10)))
            throw new ArgumentException("Check open and isolation amounts and 3-bet/4-bet multipliers.");
        if (Direct is not { } d) return;
        if (d.Stack is < 5 or > 1000 || d.Lines is not { Length: > 0 } ||
            d.Lines.DistinctBy(l => (l.Opener, l.Defender)).Count() != d.Lines.Length)
            throw new ArgumentException("Use a valid stack and distinct seat pairs for direct raises.");
        foreach (var line in d.Lines)
        {
            if (line.Opener < Seat.UTG || line.Opener >= line.Defender || line.Defender > Seat.BB)
                throw new ArgumentException("Invalid direct raise positions.");
            double open = Opens[(int)line.Opener];
            if (!(line.ThreeBet >= 2 * open - 1 && line.ThreeBet < d.Stack) ||
                line.FourBet is { } four && !(four >= 2 * line.ThreeBet - open && four < d.Stack))
                throw new ArgumentException("Use legal direct 3-bet and 4-bet totals below the stack.");
        }
    }
}

public enum Move { Fold, Call, Open, ThreeBet, FourBet, Jam, Limp, Check, Iso, Squeeze }
public sealed record Choice(Move Move, double To, string? Next);
public sealed record Spot(string Id, Seat Actor, Seat? Defender, int Level, double Paid, double Facing,
    double Pot, Choice[] Choices, double[][] Mix, double[][] Ev, double[] Reach, double[] OwnReach,
    double[][] BestContinuation);
public sealed record Result(Seat Opener, int Iterations, double Gain, double OpenRate, List<Spot> Spots);

// The first player who continues closes action to the other seats. Conditional on
// opener's cards, responders draw independently. No conditioning on folds before the opener.
public sealed class Preflop
{
    private enum Pass { Train, Report, Best }
    private readonly Equity equity;
    private readonly Rules rules;
    private readonly Sizing sizes;
    private readonly DirectStudy? study;
    private readonly Seat opener;
    private readonly double open;
    private readonly Strategy first;
    private readonly Node? limped;
    private readonly Node[] responses;
    private readonly List<Node> nodes = [];
    private readonly double[] current = new double[Classes];
    private readonly double[] average = new double[Classes];
    private int iterations;
    private bool finalized;

    public Preflop(Equity equity, Rules rules, Sizing sizes, Seat opener, DirectStudy? study = null)
    {
        sizes.Check();
        rules.Check();
        if (opener is < Seat.UTG or >= Seat.BB) throw new ArgumentOutOfRangeException(nameof(opener));
        this.equity = equity;
        this.rules = rules;
        this.sizes = sizes;
        this.opener = opener;
        this.study = study;
        open = Math.Min(sizes.Opens[(int)opener], rules.Stack);
        study?.Check(rules.Stack, opener, open);
        if (study is { ForceFolds: not ForcedFolds.None })
            throw new ArgumentException("No later seat in a direct two-player game.");
        responses = Enum.GetValues<Seat>().Where(d => d > opener && (study == null || d == study.Defender))
            .Select(d => Build(d, false, 2, d.Blind(), open, $"{opener}-{d}")).ToArray();
        if (study == null && opener == Seat.SB && sizes.SbIsolation.HasValue)
            limped = Build(Seat.BB, false, 1, 1, 1, "SB-BB-l", true);
        first = new(limped == null ? 2 : 3);
        if (study != null)
            for (int i = 0; i < Classes; ++i)
            {
                first.Play[0][i] = 1 - study.Opening[i];
                first.Play[1][i] = study.Opening[i];
            }
    }

    private sealed record Edge(Choice Choice, Node? Child);

    private sealed class Node(string id, Seat defender, bool isOpener, int level, double paid, double facing,
                              double dead, Edge[] edges)
    {
        public readonly string Id = id;
        public readonly Seat Defender = defender;
        public readonly bool IsOpener = isOpener;
        public readonly int Level = level;
        public readonly double Paid = paid, Facing = facing, Dead = dead;
        public readonly Edge[] Edges = edges;
        public readonly Strategy Strategy = new(edges.Length);
        public readonly double[] Scaled = new double[Classes], Temp = new double[Classes], Mass = new double[Classes];
        public readonly double[] Reach = new double[Classes], OwnReach = new double[Classes];
        public readonly double[] PriorFolds = new double[Classes];
        public CallPayoff? Call;
    }

    private Node Build(Seat d, bool isOpener, int level, double paid, double facing, string id, bool limp = false)
    {
        Seat actor = isOpener ? opener : d;
        bool ip = actor.IsIpTo(isOpener ? d : opener);
        double dead = rules.Dead + 1.5 - opener.Blind() - d.Blind();
        bool canCheck = paid == facing;
        List<Edge> edges = [];
        if (!canCheck) edges.Add(new(new(Move.Fold, paid, null), null));
        // In the basic model only BB may flat. The sizing study can close
        // the action at any seat. Never force a player to fold to an all-in.
        bool call = level > 2 || (study?.Flat ?? (d == Seat.BB)) || facing == rules.Stack;
        if (call) edges.Add(new(new(canCheck ? Move.Check : Move.Call, facing, null), null));
        if (facing < rules.Stack)
        {
            if (level <= 3)
            {
                var (move, mult) = level switch
                {
                    1 => (Move.Iso, sizes.SbIsolation!.Value),
                    2 => (Move.ThreeBet, ip ? sizes.ThreeIp : actor == Seat.SB ? sizes.ThreeSb : sizes.ThreeBb),
                    _ => (Move.FourBet, ip ? sizes.FourIp : sizes.FourOop)
                };
                double[] amounts = study?.Amounts(level, facing) ??
                    [sizes.Reraise(rules.Stack, opener, limp ? null : d, level, facing, mult, 2 * facing - paid)];
                for (int index = 0; index < amounts.Length; ++index)
                {
                    double to = amounts[index];
                    if (to >= rules.Stack) continue;
                    string next = id + "-r" + (amounts.Length == 1 ? "" : index.ToString());
                    edges.Add(new(new(move, to, next),
                        Build(d, !isOpener, level + 1, facing, to, next, limp)));
                }
            }
            edges.Add(new(new(Move.Jam, rules.Stack, id + "-j"),
                Build(d, !isOpener, level + 1, facing, rules.Stack, id + "-j", limp)));
        }
        var n = new Node(id, d, isOpener, level, paid, facing, dead, edges.ToArray());
        if (call) n.Call = new(equity, rules, opener, d, dead, facing, study?.SwapPosition == true);
        nodes.Add(n);
        return n;
    }

    internal IEnumerable<RoundCheckpoint.Prices> Prices()
    {
        foreach (var n in nodes)
            if (n.Facing < rules.Stack && n.Call is { } leaf)
                yield return new([leaf.Matrix(true), leaf.Matrix(false)], Classes * Classes);
    }

    public void Train(int count, CancellationToken cancellation = default)
    {
        if (finalized) throw new InvalidOperationException("Already finalized.");
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(count);
        for (int i = 0; i < count; ++i)
        {
            cancellation.ThrowIfCancellationRequested();
            iterations++;
            Defenders(Pass.Train);
            Opening(Pass.Train);
        }
    }

    private double Defenders(Pass pass)
    {
        double value = 0;
        Array.Fill(current, 1);
        foreach (var response in responses)
        {
            current.CopyTo(response.PriorFolds, 0);
            for (int h = 0; h < Classes; h++) average[h] = first.Play[1][h] * current[h];
            Visit(response, false, One, average, response.Temp, pass, response.PriorFolds, null);
            if (pass != Pass.Train) value += Mean(response.Temp);
            Product(equity.Given, response.Strategy.Play[0], average);
            for (int h = 0; h < Classes; h++) current[h] *= average[h];
        }
        if (limped != null)
        {
            Visit(limped, false, One, first.Play[2], limped.Temp, pass, One, null);
            if (pass != Pass.Train) value += Mean(limped.Temp);
        }
        return value;
    }

    private double Opening(Pass pass)
    {
        // A fold passes action to the next seat, preserving dependence on the opener's cards.
        double[] fallback = current;
        Array.Fill(fallback, 1.5 + rules.Dead);
        for (int j = responses.Length - 1; j >= 0; --j)
        {
            var n = responses[j];
            Visit(n, true, first.Play[1], One, n.Mass, pass, n.PriorFolds, fallback);
            fallback = n.Mass;
        }
        fallback.CopyTo(first.Value[1], 0);
        if (limped != null) Visit(limped, true, first.Play[2], One, first.Value[2], pass, One, null);
        Array.Clear(average);
        for (int a = 1; a < first.Count; ++a)
        for (int h = 0; h < Classes; h++)
            average[h] = pass == Pass.Best && study == null ? Math.Max(average[h], first.Value[a][h])
                : average[h] + first.Value[a][h] * first.Play[a][h];
        if (pass == Pass.Train && study == null) first.Update(One, average, iterations);
        return Mean(average);
    }

    // Values are net of live investments since the start (blinds already sunk).
    // Hero's reach is needed only for averaging, not counterfactual regret.
    private void Visit(Node n, bool heroOpens, double[] own, double[] opp, double[] output, Pass pass,
                       double[] priorFolds, double[]? fallback)
    {
        bool acting = n.IsOpener == heroOpens;
        var s = n.Strategy;
        double blind = (heroOpens ? opener : n.Defender).Blind();
        if (acting) Product(equity.Given, opp, n.Mass);
        Array.Fill(output, acting && pass == Pass.Best ? double.NegativeInfinity : 0);
        for (int a = 0; a < s.Count; ++a)
        {
            var edge = n.Edges[a];
            var p = s.Play[a];
            var v = acting ? s.Value[a] : n.Temp;
            var input = acting ? own : opp;
            if (!acting || edge.Child != null)
                for (int h = 0; h < Classes; h++) n.Scaled[h] = input[h] * p[h];
            if (edge.Child != null)
                Visit(edge.Child, heroOpens, acting ? n.Scaled : own, acting ? opp : n.Scaled, v, pass, priorFolds, null);
            else if (edge.Choice.Move is Move.Call or Move.Check)
                Product(n.Call!.Matrix(heroOpens), acting ? opp : n.Scaled, v);
            else if (acting)
            {
                double loss = blind - n.Paid;
                for (int h = 0; h < Classes; h++) v[h] = loss * n.Mass[h];
            }
            else
            {
                Product(equity.Given, n.Scaled, v);
                double win = n.Dead + n.Paid + blind;
                for (int h = 0; h < Classes; h++) v[h] *= fallback == null ? win : fallback[h];
            }
            if (!acting)
                for (int h = 0; h < Classes; ++h) output[h] += v[h];
            else if (pass == Pass.Best)
                for (int h = 0; h < Classes; ++h) output[h] = Math.Max(output[h], v[h]);
            else
                for (int h = 0; h < Classes; ++h) output[h] += p[h] * v[h];
        }
        if (!acting) return;
        if (pass == Pass.Train) s.Update(own, output, iterations);
        if (pass == Pass.Report)
        {
            for (int h = 0; h < Classes; ++h)
            {
                n.OwnReach[h] = own[h];
                n.Reach[h] = own[h] * n.Mass[h] * (heroOpens ? priorFolds[h] : 1);
                s.Normalize(h, n.Mass[h], n.Paid, blind, n.Edges[0].Choice.Move == Move.Fold);
            }
        }
    }

    public Result Finish()
    {
        if (iterations == 0 || finalized) throw new InvalidOperationException("Train before finalizing once.");
        finalized = true;
        first.SetPlay(first.Average());
        foreach (var n in nodes) n.Strategy.SetPlay(n.Strategy.Average());
        double best = Defenders(Pass.Best) + Opening(Pass.Best);
        first.CaptureBest();
        foreach (var n in nodes) n.Strategy.CaptureBest();
        double ev = Defenders(Pass.Report) + Opening(Pass.Report);
        List<Choice> opening = [new(Move.Fold, opener.Blind(), null),
            new(open == rules.Stack ? Move.Jam : Move.Open, open, responses[0].Id)];
        if (limped != null) opening.Add(new(Move.Limp, 1, limped.Id));
        var spots = new List<Spot> {
            new(opener.ToString(), opener, null, 1, opener.Blind(), 1, 1.5 + rules.Dead,
                opening.ToArray(),
                first.Play, first.Value, One, One, first.BestContinuation)
        };
        foreach (var n in nodes.OrderBy(n => n.Defender).ThenBy(n => n.Level).ThenBy(n => n.Id, StringComparer.Ordinal))
        {
            var actions = n.Edges.Select(e => e.Choice).ToArray();
            if (study == null && n.Level == 2 && n.Defender < Seat.BB)
                actions[0] = actions[0] with { Next = $"{opener}-{n.Defender + 1}" };
            spots.Add(new(n.Id, n.IsOpener ? opener : n.Defender, n.Defender, n.Level,
                n.Paid, n.Facing, n.Dead + n.Paid + n.Facing, actions,
                n.Strategy.Play, n.Strategy.Value, n.Reach, n.OwnReach, n.Strategy.BestContinuation));
        }
        return new(opener, iterations, best - ev, Mean(first.Play[1]), spots);
    }

    // Resolve each non-all-in continuation from the last average ranges. Freeze
    // those policies for a fresh preflop solve so that regret is measured against
    // one fixed game. Blend *values*, never conditional action frequencies.
    public (Preflop Tree, double MaxPostGainFraction) Refine(Runouts runouts, int steps, double blend,
        int workers = 1, CancellationToken cancellation = default)
    {
        if (!finalized) throw new InvalidOperationException("Use a finalized strategy.");
        if (!(blend is > 0 and <= 1) || steps <= 0) throw new ArgumentException("Invalid postflop settings.");
        var next = new Preflop(equity, rules, sizes, opener, study);
        var targets = next.nodes.ToDictionary(n => n.Id);
        List<(Node Node, double[] A, double[] B)> calls = [];
        foreach (var response in responses)
            Collect(response, Multiply(first.Play[1], response.PriorFolds), One);
        if (limped != null) Collect(limped, first.Play[2], One);
        double[] gains = new double[calls.Count];
        var options = new ParallelOptions { MaxDegreeOfParallelism = workers, CancellationToken = cancellation };
        Parallel.For(0, calls.Count, options, i =>
        {
            var (n, a, b) = calls[i];
            bool ip = opener.IsIpTo(n.Defender) ^ (study?.SwapPosition == true);
            double pot = n.Dead + 2 * n.Facing;
            var leaf = targets[n.Id].Call!;
            if (blend < 1) leaf.CopyFrom(n.Call!);
            gains[i] = Postflop.Reprice(runouts, equity, rules, pot, rules.Stack - n.Facing,
                ip ? b : a, ip ? a : b, leaf, blend, steps) / pot;
        });
        return (next, gains.Length == 0 ? 0 : gains.Max());

        void Collect(Node n, double[] a, double[] b)
        {
            for (int i = 0; i < n.Edges.Length; ++i)
            {
                var edge = n.Edges[i];
                if (edge.Choice.Move == Move.Fold || n.Facing == rules.Stack) continue;
                var x = n.IsOpener ? Multiply(a, n.Strategy.Play[i]) : a;
                var y = n.IsOpener ? b : Multiply(b, n.Strategy.Play[i]);
                if (edge.Child == null) calls.Add((n, x, y));
                else Collect(edge.Child, x, y);
            }
        }

        static double[] Multiply(double[] a, double[] b)
        {
            var product = new double[Classes];
            for (int i = 0; i < Classes; i++) product[i] = a[i] * b[i];
            return product;
        }
    }
}

// Conditional on hero's hand, each entry already includes the chance of the opposing hand.
internal sealed class CallPayoff
{
    private readonly double[] a = new double[Classes * Classes], b = new double[Classes * Classes];
    private readonly bool openerIp;
    private readonly double costA, costB;
    public double[] Matrix(bool opener) => opener ? a : b;

    public CallPayoff(Equity equity, Rules rules, Seat opener, Seat defender, double dead, double facing,
        bool swapPosition = false)
    {
        openerIp = opener.IsIpTo(defender) ^ swapPosition;
        costA = facing - opener.Blind();
        costB = facing - defender.Blind();
        double pot = dead + 2 * facing;
        double share = pot - rules.Fee(pot);
        for (int i = 0; i < a.Length; ++i)
        {
            double value = equity.Share[i] * share - facing;
            a[i] = equity.Given[i] * (value + opener.Blind());
            b[i] = equity.Given[i] * (value + defender.Blind());
        }
    }

    public void CopyFrom(CallPayoff previous)
    {
        previous.a.CopyTo(a, 0);
        previous.b.CopyTo(b, 0);
    }

    public void Set(Equity eq, int oop, int ip, double oopValue, double ipValue, double blend)
    {
        int i = oop * Classes + ip, j = ip * Classes + oop;
        if (openerIp) (i, j, oopValue, ipValue) = (j, i, ipValue, oopValue);
        a[i] += blend * (eq.Given[i] * (oopValue - costA) - a[i]);
        b[j] += blend * (eq.Given[j] * (ipValue - costB) - b[j]);
    }
}
