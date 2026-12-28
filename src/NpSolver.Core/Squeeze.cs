namespace NpSolver;

using static Cards;
using static Maths;

// Solve from first-in, or condition on a supplied open. The other three seats
// are out, with their blinds left in the pot. All live stacks are equal.
public sealed partial class Squeeze
{
    private enum Pass { Train, Report, Best }
    private readonly Projection projection;
    private readonly Rules rules;
    private readonly Sizing sizes;
    private readonly double dead, initialMass;
    // A null multiplier prices a squeeze as a direct 3-bet plus one full call.
    private readonly double? squeeze;
    private readonly Seat[] seats;
    private readonly Seat? fieldThird;
    private readonly DirectStudy? study;
    private double[]? priorToResponse;
    private readonly List<Node> nodes = [];
    private readonly List<End> calls = [];
    private int drawIndex;
    private readonly Node root;
    private readonly Range3[] ranges = [new(), new(), new()];
    private readonly double[] output = new double[Classes];
    private int iterations;
    private bool finalized;
    public string Id => root.Id;
    public bool SolveOpen { get; }
    public static string Group(Seat opener, Seat caller, bool solveOpen) =>
        $"{opener}.{caller}.BB" + (solveOpen ? ".joint" : "");
    public string ResponseId => SolveOpen ? Id + "-o" : Id;
    public int Decisions => nodes.Count;

    private sealed class End(double[] paid, int live, double pot)
    {
        public readonly double[] Paid = paid;
        public readonly int Live = live;
        public readonly double Pot = pot;
        public readonly double[]?[] Adjustment = new double[3][];
        public int DrawIndex;
        public double[][]? Ranges;
        public FoldCondition? Prior;
    }
    private sealed record Edge(Choice Action, Node? Child, End? Leaf);
    private sealed class Node(string id, int actor, int level, double paid, double facing, double pot, Edge[] edges)
    {
        public readonly string Id = id;
        public readonly int Actor = actor, Level = level;
        public readonly double Paid = paid, Facing = facing, Pot = pot;
        public readonly Edge[] Edges = edges;
        public Strategy Policy = new(edges.Length);
        public FoldCondition? Prior;
        public readonly Range3 Scaled = new();
        public readonly double[] Temp = new double[Classes], Own = new double[Classes], Reach = new double[Classes];
    }

    public Squeeze(Projection projection, Rules rules, Sizing sizes, Seat opener, Seat caller,
        double[]? openingRange, double? squeezeMultiple)
        : this(projection, rules, sizes, opener, caller, openingRange, squeezeMultiple, null) { }

    private Squeeze(Projection projection, Rules rules, Sizing sizes, Seat opener, Seat caller,
        double[]? openingRange, double? squeezeMultiple, Seat? fieldThird, DirectStudy? study = null)
    {
        sizes.Check();
        rules.Check();
        if (opener < Seat.UTG || opener >= caller || caller >= Seat.BB ||
            openingRange != null && (openingRange.Length != Classes || openingRange.Any(x => !(x is >= 0 and <= 1))) ||
            !(squeezeMultiple is null or >= 2 and <= 12) || sizes.Opens[(int)opener] >= rules.Stack)
            throw new ArgumentException("Check positions, opening range, stack, and squeeze multiple.");
        this.projection = projection;
        this.rules = rules;
        this.sizes = sizes;
        squeeze = squeezeMultiple;
        this.fieldThird = fieldThird;
        this.study = study;
        seats = [opener, caller, fieldThird ?? Seat.BB];
        dead = rules.Dead + 1.5 - seats.Sum(s => s.Blind());
        SolveOpen = openingRange == null;
        initialMass = openingRange == null ? 1 : Mean(openingRange);
        if (initialMass <= 0) throw new ArgumentException("Empty opening range.");
        ranges[0].Set(openingRange ?? One);
        ranges[1].Set(One);
        ranges[2].Set(One);
        double open = sizes.Opens[(int)opener];
        string id = fieldThird.HasValue ? OpeningField.Group(opener) + "-" + caller : Group(opener, caller, SolveOpen);
        var response = Build(SolveOpen ? id + "-o" : id, 1, 0, 2, 7, 6, open - 1, [open, caller.Blind(), seats[2].Blind()]);
        if (SolveOpen)
        {
            // Folding ends the first-in player's decision for zero. Any subsequent
            // blind battle belongs to a separate game outside this opening tree.
            root = new Node(id, 0, 1, 0, 1, 1.5 + rules.Dead, [
                new(new(Move.Fold, 0, null), null, null),
                new(new(Move.Open, open, response.Id), response, null)
            ]);
            nodes.Add(root);
        }
        else root = response;
        nodes.Reverse();
    }

    // Masks refer to the opener, the intermediate seat and the BB in that order.
    // A call clears one pending decision and a raise reopens action to all live opponents.
    private Node Build(string id, int actor, int raiser, int level, int live, int pending,
        double lastRaise, double[] paid, int depth = 0)
    {
        var edges = new List<Edge>();
        int bit = 1 << actor;
        double facing = paid[raiser];
        void Add(Move move, double to, string suffix)
        {
            var chips = (double[])paid.Clone();
            chips[actor] = to;
            bool raise = to > facing;
            int active = move == Move.Fold ? live ^ bit : live;
            int waiting = (raise ? active : pending) ^ bit;
            int next = (actor + 1) % 3;
            Node? child = null;
            End? leaf = null;
            // The field model joins subtrees through the first folds. Each
            // such pass is valued exactly once in the next subtree.
            if (fieldThird != null && move == Move.Fold && depth == 1 && seats[2] < Seat.BB)
            {
                string nextSeat = id[..id.LastIndexOf('-')] + "-" + (seats[2] + 1);
                edges.Add(new(new(move, to, nextSeat), null, null));
                return;
            }
            if (!SolveOpen && depth == 0 && move == Move.Fold && (fieldThird == null || seats[1] != Seat.SB))
            {
                string? nextSeat = fieldThird.HasValue ? OpeningField.Group(seats[0]) + "-" + (seats[1] + 1) : null;
                edges.Add(new(new(move, to, nextSeat), null, null));
                return;
            }
            if (waiting == 0 || (active & (active - 1)) == 0)
            {
                leaf = new(chips, active, dead + chips.Sum());
                if ((active & (active - 1)) != 0 && chips.Max() < rules.Stack)
                {
                    leaf.DrawIndex = drawIndex++;
                    calls.Add(leaf);
                }
            }
            else
            {
                while ((waiting & (1 << next)) == 0) next = (next + 1) % 3;
                string childId = id + "-" + suffix;
                if (fieldThird.HasValue && depth == 0)
                    childId = move == Move.Fold ? OpeningField.Group(seats[0]) + "-BB" : childId + "-" + seats[2];
                child = Build(childId, next, raise ? actor : raiser, raise ? level + 1 : level,
                    active, waiting, raise ? to - facing : lastRaise, chips, depth + 1);
            }
            edges.Add(new(new(move, to, child?.Id), child, leaf));
        }

        Add(Move.Fold, paid[actor], "f");
        int afterFoldNodes = nodes.Count, afterFoldCalls = calls.Count;
        Add(Move.Call, facing, "c");
        if (facing < rules.Stack)
        {
            if (level < 4)
            {
                var seat = seats[actor];
                bool ip = seat.IsIpTo(seats[raiser]);
                bool squeezing = level == 2 && actor == 2 && live == 7;
                bool fixedMultiple = squeezing && squeeze.HasValue;
                double mult = fixedMultiple ? squeeze!.Value : level == 2 ?
                    ip ? sizes.ThreeIp : seat == Seat.SB ? sizes.ThreeSb : sizes.ThreeBb :
                    ip ? sizes.FourIp : sizes.FourOop;
                Seat? direct = level == 2 && !fixedMultiple ? seat :
                    level == 3 && actor == 0 && live != 7 ? seats[raiser] : null;
                // A cold 4-bet control applies only to a new entrant
                // immediately behind the studied direct 3-bet.
                if (study?.ColdFour is double cold && seats[1] == study.Defender &&
                    fieldThird != null && depth == 1 && actor == 2 && level == 3 && live == 7)
                    Add(Move.FourBet, cold, "r");
                else if (study != null && direct == study.Defender && !squeezing)
                {
                    var amounts = study.Amounts(level, facing);
                    for (int i = 0; i < amounts.Length; ++i)
                        Add(level == 2 ? Move.ThreeBet : Move.FourBet, amounts[i], amounts.Length == 1 ? "r" : "r" + i);
                }
                else
                {
                    double size = sizes.Reraise(rules.Stack, seats[0], direct, level, facing, mult, facing + lastRaise);
                    if (squeezing && !fixedMultiple) size = (double)((decimal)size + (decimal)facing);
                    if (size < rules.Stack) Add(squeezing ? Move.Squeeze : level == 2 ? Move.ThreeBet : Move.FourBet, size, "r");
                }
            }
            Add(Move.Jam, rules.Stack, "j");
        }
        // Only close seats acting immediately behind the studied seat.
        // Build first to preserve the draw indices (and random samples)
        // of every retained three-player continuation across the controls.
        if (depth == 1 && actor == 2 && live == 7 && facing < rules.Stack &&
            fieldThird != null && study != null && seats[1] == study.Defender &&
            (study.ForceFolds == ForcedFolds.Both ||
             study.ForceFolds == (level == 2 ? ForcedFolds.AfterCall : ForcedFolds.AfterThreeBet)))
        {
            edges.RemoveRange(1, edges.Count - 1);
            nodes.RemoveRange(afterFoldNodes, nodes.Count - afterFoldNodes);
            calls.RemoveRange(afterFoldCalls, calls.Count - afterFoldCalls);
        }
        var n = new Node(id, actor, level, paid[actor], facing, dead + paid.Sum(), edges.ToArray());
        nodes.Add(n);
        return n;
    }

    public void Train(int count, CancellationToken cancellation = default)
    {
        if (finalized) throw new InvalidOperationException("Already finalized.");
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(count);
        for (int step = 0; step < count; step++)
        {
            cancellation.ThrowIfCancellationRequested();
            iterations++;
            for (int hero = 0; hero < 3; hero++)
                Visit(root, hero, Pass.Train, output);
        }
    }

    private void Visit(Node n, int hero, Pass pass, double[] dest, FoldCondition? prior = null)
    {
        prior ??= n.Prior;
        bool acting = hero == n.Actor;
        var own = ranges[n.Actor];
        var policy = n.Policy;
        Array.Fill(dest, acting && pass == Pass.Best ? double.NegativeInfinity : 0);
        for (int a = 0; a < policy.Count; a++)
        {
            var e = n.Edges[a];
            var v = acting ? policy.Value[a] : n.Temp;
            var p = policy.Play[a];
            if (acting && e.Action.Move == Move.Fold)
            {
                // What opponents do after hero folds cannot affect this payoff.
                projection.Probability(ranges[(hero + 1) % 3], ranges[(hero + 2) % 3], v,
                    seats[hero].Blind() - n.Paid, prior, 2 - hero);
            }
            else if (e.Child == null && e.Leaf == null) Array.Clear(v);
            else
            {
                n.Scaled.Set(p, own);
                ranges[n.Actor] = n.Scaled;
                if (e.Child != null) Visit(e.Child, hero, pass, v, prior);
                else Terminal(e.Leaf!, hero, v, prior);
                ranges[n.Actor] = own;
            }

            if (!acting)
                for (int h = 0; h < Classes; h++) dest[h] += v[h];
            else if (pass == Pass.Best)
                for (int h = 0; h < Classes; h++) dest[h] = Math.Max(dest[h], v[h]);
            else
                for (int h = 0; h < Classes; h++) dest[h] += p[h] * v[h];
        }
        if (!acting) return;
        if (pass == Pass.Train) policy.DiscountedUpdate(own.Weight, dest, iterations, hero == 0 ? priorToResponse : null);
        if (pass != Pass.Report) return;
        projection.Probability(ranges[(hero + 1) % 3], ranges[(hero + 2) % 3], n.Reach, 1, prior, 2 - hero);
        for (int h = 0; h < Classes; h++)
        {
            double mass = n.Reach[h];
            n.Own[h] = own.Weight[h];
            n.Reach[h] = mass * n.Own[h];
            if (hero == 0 && priorToResponse != null) n.Reach[h] *= priorToResponse[h];
            policy.Normalize(h, mass, n.Paid, seats[hero].Blind(), true);
        }
    }

    private void Terminal(End e, int hero, double[] dest, FoldCondition? prior)
    {
        int x = (hero + 1) % 3, y = (hero + 2) % 3;
        double cost = e.Paid[hero] - seats[hero].Blind();
        if ((e.Live & (e.Live - 1)) == 0)
        {
            projection.Probability(ranges[x], ranges[y], dest, e.Pot - cost, prior, 2 - hero);
            return;
        }
        if ((e.Live & (1 << x)) == 0) (x, y) = (y, x);
        projection.Showdown(ranges[x], ranges[y], dest, e.Live == 7, e.Pot - rules.Fee(e.Pot), cost,
            e.Adjustment[hero], prior, hero == 2 ? 0 : x == 2 ? 1 : 2);
    }

    public Result Finish()
    {
        if (iterations == 0 || finalized) throw new InvalidOperationException("Train before finalizing once.");
        finalized = true;
        foreach (var n in nodes) n.Policy.SetPlay(n.Policy.Average());
        double gain = 0;
        for (int hero = 0; hero < 3; hero++)
        {
            Visit(root, hero, Pass.Best, output);
            double best = Weighted();
            foreach (var n in nodes)
                if (n.Actor == hero) n.Policy.CaptureBest();
            Visit(root, hero, Pass.Report, output);
            double improvement = best - Weighted();
            if (improvement < -1e-8) throw new InvalidOperationException("Invalid best response.");
            gain += improvement;
            double Weighted()
            {
                double sum = 0;
                for (int i = 0; i < Classes; ++i) sum += Combos(i) * output[i] * ranges[hero].Weight[i];
                return sum / (Pairs * initialMass);
            }
        }
        var spots = nodes.Select(n => new Spot(n.Id, seats[n.Actor], n.Level == 1 ? null : seats[1], n.Level, n.Paid, n.Facing, n.Pot,
            n.Edges.Select(e => e.Action).ToArray(), n.Policy.Play, n.Policy.Value, n.Reach, n.Own,
            n.Policy.BestContinuation)).ToList();
        return new(seats[0], iterations, gain, SolveOpen ? Mean(root.Policy.Play[1]) : initialMass, spots);
    }

    internal IEnumerable<RoundCheckpoint.Prices> Prices() =>
        calls.Select(c => new RoundCheckpoint.Prices(c.Adjustment, c.Live == 7 ? Classes : Classes * Classes));

    // The previous average preflop policy induces the ranges for every call.
    // Reprice those calls, then restart regret matching on the resulting fixed
    // payoff game. A folded range still affects the chance of each live matchup.
    internal (Squeeze Tree, double PairGain) Refine(Runouts data, ThreeBoards boards, MultiAccuracy accuracy,
        double blend, int round, int workers, CancellationToken cancel)
    {
        if (!finalized) throw new InvalidOperationException("Finalize ranges before repricing.");
        var next = new Squeeze(projection, rules, sizes, seats[0], seats[1], SolveOpen ? null : ranges[0].Weight, squeeze, fieldThird, study);
        // A blind forced out after both moves can have no postflop
        // continuation in its own lane. Only the next blind's lane prices it.
        if (calls.Count == 0) return (next, 0);
        Collect(root);
        var gains = new double[calls.Count];
        var opt = new ParallelOptions { MaxDegreeOfParallelism = workers, CancellationToken = cancel };
        Parallel.For(0, calls.Count, opt, index =>
        {
            End source = calls[index], target = next.calls[index];
            var reach = source.Ranges!;
            if (reach.Any(r => Mean(r) <= 0)) return;
            double check = source.Pot - rules.Fee(source.Pot);
            double paid = source.Paid.Max();
            void Blend(int actor, double[] delta)
            {
                var old = source.Adjustment[actor];
                for (int i = 0; i < delta.Length; i++)
                    delta[i] = blend * delta[i] + (1 - blend) * (old?[i] ?? 0);
                target.Adjustment[actor] = delta;
            }
            if (source.Live == 7)
            {
                var post = new ThreePostflop(boards, seats, reach, rules, source.Pot, paid,
                    data.Seed, 1000 * round + source.DrawIndex, source.Prior);
                var delta = post.Solve(accuracy.SampleSteps, accuracy.Batch, accuracy.Draws, cancel);
                if (delta == null) return;
                for (int actor = 0; actor < 3; ++actor) Blend(actor, delta[actor]);
                return;
            }

            int folded = source.Live == 6 ? 0 : source.Live == 5 ? 1 : 2;
            int x = (folded + 1) % 3, y = (folded + 2) % 3;
            bool ip = seats[x].IsIpTo(seats[y]);
            int third = folded == 2 ? 0 : (ip ? y : x) == 2 ? 1 : 2;
            double[] weights = projection.FoldWeights(reach[folded], source.Prior, third);
            var eq = projection.Eq;
            var leaf = new CallPayoff(eq, rules, seats[x], seats[y], source.Pot - 2 * paid, paid);
            gains[index] = Postflop.Reprice(data, eq, rules, source.Pot, rules.Stack - paid,
                reach[ip ? y : x], reach[ip ? x : y], leaf, 1, accuracy.HeadsUp, weights) / source.Pot;
            for (int actor = 0; actor < 3; ++actor)
            {
                if (actor == folded) continue;
                double[] delta = new double[Classes * Classes], matrix = leaf.Matrix(actor == x);
                for (int h = 0; h < Classes; ++h)
                for (int v = 0; v < Classes; ++v)
                {
                    int k = h * Classes + v;
                    delta[v * Classes + h] = matrix[k] / eq.Given[k] -
                        (eq.Share[k] * check - paid + seats[actor].Blind());
                }
                Blend(actor, delta);
            }
        });
        return (next, gains.Max());

        void Collect(Node n, FoldCondition? prior = null)
        {
            prior ??= n.Prior;
            var old = ranges[n.Actor];
            for (int a = 0; a < n.Edges.Length; ++a)
            {
                var edge = n.Edges[a];
                n.Scaled.Set(n.Policy.Play[a], old);
                ranges[n.Actor] = n.Scaled;
                if (edge.Child != null) Collect(edge.Child, prior);
                else if (edge.Leaf != null && (edge.Leaf.Live & (edge.Leaf.Live - 1)) != 0 &&
                    edge.Leaf.Paid.Max() < rules.Stack)
                {
                    edge.Leaf.Ranges = ranges.Select(r => r.Weight.ToArray()).ToArray();
                    edge.Leaf.Prior = prior;
                }
            }
            ranges[n.Actor] = old;
        }
    }
}

public sealed record MultiAccuracy(int Rounds, int Warmup, int Preflop, int HeadsUp, int SampleSteps, int Batch, int Draws)
{
    public void Check()
    {
        if (Rounds is < 1 or > 100 || Warmup is < 1 or > 100_000 || Preflop is < 1 or > 100_000 ||
            HeadsUp is < 1 or > 10_000 || SampleSteps is < 1 or > 10_000 || Batch is < 1 or > 8192 ||
            Draws is < 1 or > 16384) throw new ArgumentException("Check three-way solve accuracy.");
    }
}

public static class SqueezeEngine
{
    public static Result Solve(Squeeze tree, Runouts data, ThreeBoards boards, MultiAccuracy accuracy, int workers,
        Action<Progress, Result>? onRound = null, CancellationToken cancel = default, RoundCheckpoint? checkpoint = null,
        Action<Squeeze>? onFinished = null)
    {
        accuracy.Check();
        int start = checkpoint?.Restore(tree.Prices(), accuracy.Rounds) ?? 0;
        tree.Train(accuracy.Warmup, cancel);
        var result = tree.Finish();
        void Report(Progress progress)
        {
            checkpoint?.Record(progress, accuracy.Rounds, tree.Prices());
            onRound?.Invoke(progress, result);
        }
        if (start == 0) Report(new(0, result.OpenRate, result.Gain, 0, 0));
        for (int round = start + 1; round <= accuracy.Rounds; round++)
        {
            var blend = round == 1 ? 1 : Math.Min(.6, 2.0 / (round + 1));
            var (next, gain) = tree.Refine(data, boards, accuracy, blend, round, workers, cancel);
            tree = next;
            tree.Train(round == accuracy.Rounds ? accuracy.Preflop : accuracy.Warmup, cancel);
            var previous = result;
            result = tree.Finish();
            // Variation distance of the first decision, conditional on entering
            // the game (before the open for a joint solve, after it otherwise).
            double delta = 0;
            var root = result.Spots[0];
            for (int h = 0; h < Classes; h++)
            for (int a = 0; a < root.Choices.Length; ++a)
                delta += Combos(h) * root.Reach[h] * Math.Abs(root.Mix[a][h] - previous.Spots[0].Mix[a][h])
                    / (2 * Pairs * (tree.SolveOpen ? 1 : result.OpenRate));
            Report(new(round, result.OpenRate, result.Gain, gain, delta));
        }
        onFinished?.Invoke(tree);
        return result;
    }
}
