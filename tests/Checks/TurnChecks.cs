using NpSolver;
using static NpSolver.Cards;
using static Check;

internal static class TurnChecks
{
    public static void Shared(Equity eq, string path)
    {
        using var mapped = Runouts.Load(path, eq, shared: true);
        using var resident = Runouts.Load(path, eq);
        That(mapped.Name == resident.Name, "Mapping changed cache metadata");
        Parallel.For(0, Classes, new ParallelOptions { MaxDegreeOfParallelism = 3 }, h =>
        {
            for (int v = Classes - 1; v >= h; --v)
            {
                int k = h * Classes + v;
                That(mapped.Points(k).SequenceEqual(resident.Points(k)), $"Shared distribution differs for {h}/{v}");
            }
        });
        Console.WriteLine($"{resident.Name}: all shared rows agree across workers.");
    }

    public static void Flop(Equity eq, string high, string distribution)
    {
        using var a = new BinaryReader(File.OpenRead(high));
        using var b = new BinaryReader(File.OpenRead(distribution));
        var before = new Runouts.Indexed(a, eq);
        var after = new Runouts.Indexed(b, eq);
        var x = before.Layout;
        var y = after.Layout;
        That(x.Flop == FlopSignal.High && y.Flop == FlopSignal.Distribution &&
            x.Flops == y.Flops && x.Turns == y.Turns && x.StrengthDraws == y.StrengthDraws &&
            x.Signal == y.Signal && x.Seed == y.Seed && x.Samples == y.Samples &&
            x.PublicFlops == y.PublicFlops && x.Name != y.Name, "Change only the public flop label");
        var wins = new double[x.Cells / x.PublicFlops];
        var losses = new double[wins.Length];
        double worst = 0;
        bool changed = false;
        foreach (var (h, v) in new[] { ("AA", "KK"), ("99", "99"), ("A7o", "54o"), ("65s", "T9o") })
        {
            Array.Clear(wins);
            Array.Clear(losses);
            int i = Array.IndexOf(Names, h), j = Array.IndexOf(Names, v);
            int k = Math.Min(i, j) * Classes + Math.Max(i, j);
            var original = before.Points(k);
            var regrouped = after.Points(k);
            changed |= !original.SequenceEqual(regrouped);
            foreach (var p in original)
            {
                wins[p.Index % wins.Length] += p.Win;
                losses[p.Index % wins.Length] += p.Loss;
            }
            foreach (var p in regrouped)
            {
                wins[p.Index % wins.Length] -= p.Win;
                losses[p.Index % wins.Length] -= p.Loss;
            }
            worst = Math.Max(worst, wins.Sum(Math.Abs) + losses.Sum(Math.Abs));
        }
        That(changed && worst < 1e-6, "Changing only the public partition must preserve private payoffs");
        Console.WriteLine($"Flop distribution marginal L1 at most {worst:E3}.");
    }

    public static void Signal(Equity eq, string before, string after)
    {
        static ulong Board(params int[] cards) => cards.Aggregate(0UL, (m, c) => m | 1UL << c);
        That(Runouts.RiverBlock(Board(12, 13, 27, 3, 20), RiverSignal.FourStraight) == 1, "Wheel with a gap");
        That(Runouts.RiverBlock(Board(12, 22, 34, 10, 16), RiverSignal.FourStraight) == 1, "Broadway with a gap");
        That(Runouts.RiverBlock(Board(12, 25, 0, 1, 20), RiverSignal.FourStraight) == 0, "Count distinct ranks");
        That(Runouts.RiverBlock(Board(0, 12, 5, 23, 40), RiverSignal.Flush) == 1 &&
            Runouts.RiverBlock(Board(0, 12, 18, 23, 40), RiverSignal.Flush) == 0, "Three cards of one suit");

        using var a = new BinaryReader(File.OpenRead(before));
        using var b = new BinaryReader(File.OpenRead(after));
        var original = new Runouts.Indexed(a, eq);
        var observed = new Runouts.Indexed(b, eq);
        var x = original.Layout;
        var y = observed.Layout;
        That(x.RiverBlocks == 1 && y.RiverBlocks == 2 && x.PublicFlops == y.PublicFlops &&
            x.Flops == y.Flops && x.Turns == y.Turns && x.StrengthDraws == y.StrengthDraws &&
            x.Seed == y.Seed && x.Samples == y.Samples, "Change only the shared river observation");
        var oop = new double[Classes];
        var ip = new double[Classes];
        oop[Array.IndexOf(Names, "A7o")] = 1;
        oop[Array.IndexOf(Names, "65s")] = .4;
        ip[Array.IndexOf(Names, "KK")] = .5;
        ip[Array.IndexOf(Names, "65s")] = 1;
        var old = new Joint(x, eq, oop, ip, indexed: original);
        var next = new Joint(y, eq, oop, ip, indexed: observed);
        double worst = 0;
        for (int k = 0; k < old.Streets.Length; ++k)
        {
            var s = old.Streets[k];
            var t = next.Streets[k];
            That(t.Splits == (t == next.River ? 2 : 1), "No future observation before the river");
            int size = s.Width * s.Width;
            foreach (int seat in new[] { 0, 1 })
            foreach (bool wins in new[] { false, true })
            {
                var source = (wins ? s.Win : s.Mass)[seat];
                var split = (wins ? t.Win : t.Mass)[seat];
                double error = 0;
                for (int i = 0; i < source.Length; ++i)
                {
                    int j = i / size * size * t.Splits + i % size;
                    double diff = source[i] - split[j];
                    if (t.Splits == 2) diff -= split[j + size];
                    error += Math.Abs(diff);
                }
                worst = Math.Max(worst, error);
            }
        }
        That(worst < 1e-6, "Changing public river observations changed the distribution");
        var reach = new double[next.River.Count];
        var mass = new double[reach.Length];
        Array.Fill(reach, 1, y.States, y.States);
        next.River.Multiply(0, false, reach, mass, y.PublicFlops - 1);
        That(mass.Take(y.States).Sum() == 0 && mass.Sum() > 0, "Never combine different public observations");
        var (_, gain) = new Postflop(next, new Rules(100, .05, 4), 5.5, 97.5).Solve(8);
        That(double.IsFinite(gain) && gain >= 0, "Public river traversal and payoff export");
        var map = new RangeBuckets(y, eq, oop, ip, null, observed, default, RangeGrouping.All);
        int h = Array.IndexOf(Names, "A7o"), v = Array.IndexOf(Names, "KK");
        for (int group = 0; group < y.PublicFlops; ++group)
        foreach (int seat in new[] { 0, 1 })
        {
            var ids = next.Streets.Select(s => map.PolicyIndices(s, seat, seat == 0 ? h : v, group)).ToArray();
            // Check both river blocks and every turn/river refinement. Every
            // private prefix must produce one earlier decision index.
            for (int i = 0; i < next.River.Count; ++i)
            {
                int key = (group * next.River.Count + i) * y.States + i % y.States;
                int dest = map.Remap(h, v, key, key);
                That(key / (y.States * y.States) == dest / (y.States * y.States), "Keep the public block");
                int rank = (seat == 0 ? dest / y.States : dest) % y.States;
                for (int k = 0; k < ids.Length; ++k)
                {
                    var s = next.Streets[k];
                    int size = y.States / s.Width;
                    int offset = s == next.River ? i / y.States * y.States : 0;
                    That(ids[k][offset + i % y.States / size] == offset + rank / size, "No future card in earlier action");
                }
            }
        }
        Console.WriteLine($"{y.Signal} marginal L1 at most {worst:E3}. Joint, traversal and export OK.");
    }

    public static void Recall(Equity eq, string path)
    {
        int a = Array.IndexOf(Names, "A7o"), b = Array.IndexOf(Names, "J9s");
        double[] oop = new double[Classes], ip = new double[Classes];
        oop[a] = 1;
        ip[b] = 1;
        var rules = new Rules(100, .05, 4);
        var data = Runouts.Load(path, eq);
        var joint = new Joint(data, eq, oop, ip);
        var buckets = new RangeBuckets(data, eq, oop, ip, null, null, default, RangeGrouping.River);
        var remapped = new Joint(data, eq, oop, ip, buckets: buckets);
        static double SumRow(double[] matrix, int i, int width)
        {
            double sum = 0;
            for (int k = i * width; k < (i + 1) * width; ++k) sum += matrix[k];
            return sum;
        }
        for (int seat = 0; seat < 2; ++seat)
        {
            var mass = joint.River.Mass[seat];
            var share = joint.River.Win[seat];
            var next = new double[mass.Length / data.States];
            for (int i = 0; i < next.Length; ++i)
            {
                double m = SumRow(mass, i, data.States);
                if (m == 0) continue;
                double win = SumRow(share, i, data.States);
                int rank = Strength.River((int)Math.Round(1980 * win / m));
                next[i / Runouts.Rivers * Runouts.Rivers + rank] += m;
            }
            for (int i = 0; i < next.Length; ++i)
            {
                double actual = SumRow(remapped.River.Mass[seat], i, data.States);
                Near(actual, next[i], 1e-9, "Only the private river bucket may change");
            }
            Near(remapped.River.Win[seat].Sum(), share.Sum(), 1e-9, "Calibrating river ranks changed equity");
        }
        var (values, gain) = new Postflop(joint, rules, 6, 97).Solve(9);
        That(Postflop.FlopAmounts(6, 3, [75, 33, 50, 125]).SequenceEqual([1.98, 3.0]),
            "Sort and merge all-ins for short stacks");
        var standard = new Postflop(joint, rules, 6, 97, [50]).Solve(9);
        That(standard.Values.Ip.SequenceEqual(values.Ip) && standard.Values.Oop.SequenceEqual(values.Oop) &&
            standard.Values.Pot.SequenceEqual(values.Pot), "Explicit standard bet should give the original tree");
        double expected = 0;
        for (int i = 0; i < values.Ip.Length; ++i)
        {
            double m = joint.River.Mass[0][i];
            expected += m * values.Ip[i] + (m - joint.River.Win[0][i]) * values.Pot[i];
        }
        using var reader = new BinaryReader(File.OpenRead(path));
        using var evaluation = new BinaryReader(File.OpenRead(path));
        var replay = new HandRecall(reader, eq, null, null, evaluation).Evaluate(rules, 6, 97, ip, oop, true, 9);
        Near(replay.GameGain, gain, 1e-9, "Indexed runouts changed the game");
        Near(replay.Hands[b].Played, expected, 1e-8, "Replay differs from exported IP values");
        Near(replay.Hands[b].Checkdown, 5.7 * eq.Share[b * Classes + a], 1e-5, "Checkdown vs known hand");
        Near(replay.WeightedBest, replay.Pooled.Best, 1e-9, "A singleton has no extra information");
        Near(replay.Pooled.Replay!.Response, replay.Pooled.Best, 1e-9, "Replayed pooled best response");
        using var x = new BinaryReader(File.OpenRead(path));
        using var y = new BinaryReader(File.OpenRead(path));
        var sizes = new HandRecall(x, eq, null, null, y).Evaluate(rules, 6, 97, oop, ip, false, 9,
            flopPercent: [33, 75]);
        Near(sizes.Pooled.Replay!.Response, sizes.Pooled.Best, 1e-9, "Multiple flop size replay");
        Near(sizes.GameGain, new Postflop(joint, rules, 6, 97, [33, 75]).Solve(9).Gain, 1e-9,
            "Both games should have the requested flop sizes");
        for (int i = 0; i < Classes; ++i)
        {
            var row = replay.Hands[i];
            Near(row.Replay!.Played, row.Played, 1e-9, "Replayed average policy");
            Near(row.Replay.Response, row.Best, 1e-9, "Replayed hand-specific best response");
            Near(row.Replay.Betting.Sum(), row.Played - row.Checkdown, 1e-9, "Street betting increments");
            That(row.Replay.Responding.All(x => x >= -1e-9), "In-sample responses should never lose");
        }
        // The solver exports a value for every hand (also hands absent
        // from its own range). Compare both seat orders and reuse the
        // very same buffers for the next, different pair of ranges.
        var grouped = Runouts.Load(path, eq, RangeGrouping.All);
        var leaf = new CallPayoff(eq, rules, Seat.BTN, Seat.BB, .5, 3);
        using var auditFile = new BinaryReader(File.OpenRead(path));
        var audit = new HandRecall(auditFile, eq, null, null);
        oop[b] = .35;
        ip[Array.IndexOf(Names, "AA")] = .5;
        var all = new RangeBuckets(data, eq, oop, ip, null, null, default, RangeGrouping.All);
        var profiles = new RangeBuckets(data, eq, oop, ip, null, null, default, RangeGrouping.Opponent);
        var outcomes = new RangeBuckets(data, eq, oop, ip, null, null, default, RangeGrouping.Outcomes);
        var original = new Joint(data, eq, oop, ip, buckets: all);
        var revised = new Joint(data, eq, oop, ip, buckets: profiles);
        var combined = new Joint(data, eq, oop, ip, buckets: outcomes);
        for (int seat = 0; seat < 2; ++seat)
        {
            Near(revised.River.Win[seat].Sum(), original.River.Win[seat].Sum(), 1e-9, "Showdown strength");
            Near(combined.River.Win[seat].Sum(), original.River.Win[seat].Sum(), 1e-9, "Combined strength");
            foreach (var street in original.Streets.SkipLast(1))
            for (int g = 0; g < data.PublicFlops; g++)
            foreach (var hand in new[] { a, b, Array.IndexOf(Names, "AA") })
            {
                That(profiles.PolicyIndices(street, seat, hand, g).SequenceEqual(all.PolicyIndices(street, seat, hand, g)),
                    "No change in earlier observations when clustering rivers by opponent rank");
                var earlier = outcomes.PolicyIndices(street, seat, hand, g);
                var final = outcomes.PolicyIndices(combined.River, seat, hand, g);
                int step = combined.River.Width / street.Width;
                for (int i = 0; i < final.Length; ++i)
                    That(final[i] % combined.River.Width / step == earlier[i % combined.River.Width / step],
                        "Future private and public observations must not affect an earlier group");
            }
        }
        for (int pass = 0; pass < 2; ++pass)
        {
            const double pot = 6.5;
            Postflop.Reprice(grouped, eq, rules, pot, 97, oop, ip, leaf, 1, 9);
            bool inPosition = pass == 0;
            var other = inPosition ? oop : ip;
            var result = audit.Evaluate(rules, pot, 97, inPosition ? ip : oop, other, inPosition, 9,
                grouping: RangeGrouping.All);
            for (int h = 0; h < Classes; ++h)
            {
                double value = 0, prob = 0;
                for (int v = 0; v < Classes; ++v)
                {
                    int k = h * Classes + v;
                    value += leaf.Matrix(inPosition)[k] * other[v];
                    prob += eq.Given[k] * other[v];
                }
                Near(value / prob + (inPosition ? 3 : 2), result.Hands[h].Played, 1e-6,
                    "Repriced call must match the fixed strategy for this hand");
            }
            (oop, ip) = (ip, oop);
        }
        Console.WriteLine("Hand recall: IP/OOP exports, equity, repricing and frozen response replay OK.");
    }

    private static void Discounting()
    {
        var unit = Enumerable.Repeat(1d, 48).ToArray();
        var weights = unit.Select((_, i) => i / 48d).ToArray();
        var zero = new double[unit.Length];
        var fast = new Strategy(3, unit.Length);
        var scalar = new Strategy(3, unit.Length);
        // Supplying an explicit prior selects the generic, hand-by-hand path.
        for (int step = 1; step <= 11; ++step)
        {
            for (int a = 0; a < fast.Count; ++a)
            for (int h = 0; h < unit.Length; ++h)
                scalar.Value[a][h] = fast.Value[a][h] = (h * (step + 5 * a) % 13 - 6) * .025;
            fast.DiscountedUpdate(weights, zero, step);
            scalar.DiscountedUpdate(weights, zero, step, unit);
        }
        var avg = fast.Average();
        var expected = scalar.Average();
        fast.Restart();
        for (int a = 0; a < fast.Count; ++a)
        {
            That(avg[a].SequenceEqual(expected[a]), "Discounting changed the strategy");
            That(fast.Average()[a].All(x => x == 1d / fast.Count), "Group restart kept an old policy");
        }
    }

    public static void Run(Equity eq, string basicCache, string turnCache)
    {
        Discounting();
        var basic = Runouts.Load(basicCache, eq);
        var turns = Runouts.Load(turnCache, eq);
        That(basic.Turns == 1 && basic.PublicFlops == 1 && turns.Turns > 1 && basic.Flops == turns.Flops &&
            basic.Samples == turns.Samples && turns.Samples % 2 == 0 && basic.Seed == turns.Seed &&
            basic.Signal == RiverSignal.None && turns.Signal == RiverSignal.None,
            "Use matching caches with an even number of draws");
        // For even sample counts the player cards, flops and river boards are
        // identical. Forgetting the turn should undo the split in both directions.
        int Collapse(int s) => s / (turns.Turns * Runouts.Rivers) * Runouts.Rivers + s % Runouts.Rivers;
        double worst = 0;
        foreach (var (h, v) in new[] { ("AA", "KK"), ("99", "99"), ("A6o", "Q2s"), ("A5s", "K8o"), ("76s", "T9o") })
        {
            int i = Array.IndexOf(Names, h), j = Array.IndexOf(Names, v);
            int k = Math.Min(i, j) * Classes + Math.Max(i, j);
            var wins = new double[basic.States * basic.States];
            var losses = new double[wins.Length];
            foreach (var p in turns.Points(k))
            {
                int n = Collapse(p.Index / turns.States % turns.States) * basic.States + Collapse(p.Index % turns.States);
                wins[n] += p.Win;
                losses[n] += p.Loss;
            }
            foreach (var p in basic.Points(k))
            {
                wins[p.Index] -= p.Win;
                losses[p.Index] -= p.Loss;
            }
            worst = Math.Max(worst, wins.Sum(Math.Abs) + losses.Sum(Math.Abs));
        }
        That(worst < 1e-6, "Turn marginal changed the two-street distribution");
        var oop = new double[Classes];
        var ip = new double[Classes];
        oop[Array.IndexOf(Names, "Q2s")] = 1;
        ip[Array.IndexOf(Names, "A6o")] = 1;
        var joint = new Joint(turns, eq, oop, ip);
        That(joint.Streets.Length == 3 && joint.Streets[1].Size == turns.Flops * turns.Turns * turns.PublicFlops,
            "Remember public and private flop information on the turn");
        foreach (var street in joint.Streets)
        {
            Near(street.Mass[0].Sum(), 1, 1e-6, "Chance mass");
            Near(street.Win[0].Sum() + street.Win[1].Sum(), 1, 1e-6, "Shares sum to one");
            double[] sparse = Enumerable.Range(0, street.Size).Select(i => i % 7 < 2 ? (i + 1d) / street.Size : 0d).ToArray();
            var reference = new double[street.Size];
            var actual = new double[street.Size];
            foreach (int hero in new[] { 0, 1 })
            foreach (bool showdown in new[] { false, true })
            {
                Maths.Product((showdown ? street.Win : street.Mass)[hero], sparse, reference, street.Width);
                street.Multiply(hero, showdown, sparse, actual);
                That(actual.SequenceEqual(reference), "Sparse reach changed the arithmetic order");
                if (street == joint.River)
                {
                    int last = turns.PublicFlops - 1;
                    street.Pack(last);
                    var block = new double[street.Count];
                    street.Multiply(hero, showdown, sparse[^street.Count..], block, last);
                    That(block.SequenceEqual(reference[^street.Count..]), "Packed river probabilities");
                }
                if (turns.PublicFlops > 1)
                {
                    var part = new double[street.Width];
                    street.Multiply(hero, showdown, sparse[^street.Width..], part, turns.PublicFlops - 1);
                    That(part.SequenceEqual(reference[^street.Width..]), "Public group offset");
                }
            }
            if (turns.PublicFlops == 1) continue;
            // No private ace or king in Q2s vs A6o except one A. The highest
            // group contains flops with one of the 3 remaining aces (or 3 A and 4 K).
            int high = turns.PublicFlops == 4 ? 3 : 7;
            double expected = 1 - (48 - high) * (47 - high) * (46 - high) / (48d * 47 * 46);
            double observed = street.Mass[0].TakeLast(street.Width * street.Width).Sum();
            if (turns.Flop == FlopSignal.High) Near(observed, expected, .016, "High flop frequency given blockers");
            var opp = new double[street.Size];
            var mass = new double[street.Size];
            Array.Fill(opp, 1, opp.Length - street.Width, street.Width);
            Maths.Product(street.Mass[0], opp, mass, street.Width);
            Near(mass.Sum(), observed, 1e-9, "Block traversal");
            Near(mass.SkipLast(street.Width).Sum(), 0, 1e-10, "No leakage to another public board");
        }
        joint.Recondition(turns, eq, ip, oop, null, null);
        var river = joint.River;
        var ones = Enumerable.Repeat(1d, river.Count).ToArray();
        var standard = new double[river.Count];
        var current = new double[river.Count];
        Maths.Product(river.Win[0], ones, standard, river.Width, (turns.PublicFlops - 1) * river.Count);
        river.Multiply(0, true, ones, current, turns.PublicFlops - 1);
        That(current.SequenceEqual(standard), "Changing ranges invalidates the last packed river");
        var (_, gain) = new Postflop(joint, new Rules(100, .05, 4), 5.5, 97.5).Solve(32);
        That(double.IsFinite(gain) && gain >= 0, "Three-street traversal");
        Console.WriteLine($"Turn marginal L1 at most {worst:E3}; 3-street traversal and export OK.");
    }
}
