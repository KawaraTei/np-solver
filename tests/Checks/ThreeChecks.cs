using NpSolver;
using static Check;
using static NpSolver.Cards;

internal static class ThreeChecks
{
    public static void Field(Equity eq, string file, Seat opener, int count)
    {
        var projection = new Projection(eq, ThreeWayChance.Load(file, eq));
        var folds = Enumerable.Range(0, Classes).Select(i => (i % 13) / 13d).ToArray();
        var prior = new FoldCondition();
        var projector = new FoldProjector(projection);
        projector.Project(folds, null, prior);
        if (opener == Seat.CO && DealRows.Supported) CompareRows(projection, prior);
        var exact = projection.FoldWeights(folds);
        for (int i = 0; i < Classes; i++)
        for (int j = 0; j < Classes; j++)
            Near(prior[i,j], exact[i * Classes + j], 2e-12, "Pass given two hands");
        var sizing = new Sizing([2,2,2.3,2.5,3], 3.2, 4.2, 4.4, 2.25, 2.5,
            Direct: new(100, [new(Seat.CO, Seat.BB, 13.5), new(Seat.CO, Seat.SB, 11.5)]));
        var rules = new Rules(100, .05, 4);
        var tree = new Squeeze.OpeningField(projection, rules, sizing, opener, null);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        tree.Train(count);
        var result = tree.Finish();
        var nodes = result.Spots.ToDictionary(n => n.Id);
        var group = Squeeze.OpeningField.Group(opener);
        double Reach(Spot n) => Maths.Mean(n.Reach);
        foreach (var n in result.Spots)
        for (int a = 0; a < n.Choices.Length; a++)
        {
            var move = n.Choices[a];
            if (move.Next == null) continue;
            var child = nodes[move.Next];
            Near(Reach(child), Reach(n) * Engine.Frequency(n, a), 1e-10, move.Next + " probability");
            Near(child.Pot, n.Pot + move.To - n.Paid, 1e-10, move.Next + " pot");
        }
        Near(nodes[group + "-BB"].Pot, sizing.Opens[(int)opener] + 1.5, 1e-10, "Direct BB pot");
        if (opener == Seat.BTN)
        {
            var three = new Squeeze(projection, rules, sizing, opener, Seat.SB, null, null);
            three.Train(count);
            var other = three.Finish();
            Near(result.OpenRate, other.OpenRate, 1e-10, "BTN field vs joint");
            Near(result.Gain, other.Gain, 1e-10, "BTN field gain vs joint");
        }
        else
        {
            var sb = nodes[group + "-BTN-c-SB"];
            var bb = nodes[group + "-BTN-c-BB"];
            if (opener == Seat.CO)
            {
                Near(bb.Choices.Single(c => c.Move == Move.Squeeze).To, 15.8, 1e-10, "BB squeeze after BTN call");
                Near(sb.Choices.Single(c => c.Move == Move.Squeeze).To, 13.8, 1e-10, "SB squeeze after BTN call");
                Near(nodes[group + "-SB-c-BB"].Choices.Single(c => c.Move == Move.Squeeze).To, 15.8,
                    1e-10, "SB call adds the whole open including the blind");
                var trial = new DirectStudy(Seat.SB, result.Spots[0].Mix[1],
                    [new(8, [16, 19]), new(12, [25])]);
                var study = new Squeeze.OpeningField(projection, rules, sizing, opener, null, trial);
                study.Train(15);
                var report = study.Finish();
                var direct = trial.Decision(report);
                var treeById = report.Spots.ToDictionary(n => n.Id);
                That(report.Spots[0].Mix[1].SequenceEqual(trial.Opening), "Locked CO in field study");
                That(trial.Values(report).Rake == null, "Two players do not account for the entire pot");
                Near(treeById[sb.Id].Choices.Single(c => c.Move == Move.Squeeze).To, 13.8, 1e-10,
                    "SB direct size must not change its squeeze after a flat");
                foreach (var line in trial.Lines)
                {
                    var cold = treeById[direct.Choices.Single(a => a.To == line.ThreeBet).Next!];
                    That(cold.Actor == Seat.BB && cold.Choices.Any(a => a.Move == Move.FourBet),
                        "BB must still act after SB raises");
                    var back = treeById[cold.Choices.Single(a => a.Move == Move.Fold).Next!];
                    That(back.Actor == opener && back.Choices.Where(a => a.Move == Move.FourBet)
                        .Select(a => a.To).SequenceEqual(line.FourBets), "CO reply after BB folds");
                }
                foreach (var restriction in new[] { ForcedFolds.AfterCall, ForcedFolds.AfterThreeBet, ForcedFolds.Both })
                {
                    var locked = trial with { Defender = Seat.BTN, ForceFolds = restriction, Lines = [new(7.5,[15])] };
                    var counterfactual = new Squeeze.OpeningField(projection, rules, sizing, opener, null, locked);
                    counterfactual.Train(3);
                    var spots = counterfactual.Finish().Spots.ToDictionary(n => n.Id);
                    foreach (var s in new[] { Seat.SB, Seat.BB })
                    {
                        That((spots[group + "-BTN-c-" + s].Choices.Length == 1) ==
                            (restriction != ForcedFolds.AfterThreeBet), "Call control");
                        That((spots[group + "-BTN-r-" + s].Choices.Length == 1) ==
                            (restriction != ForcedFolds.AfterCall), "Three-bet control");
                        That(spots[group + "-" + s].Choices.Any(a => a.Move == Move.ThreeBet), "Free after a fold");
                        That(spots[group + "-BTN-j-" + s].Choices.Length == 2, "Free after a jam");
                    }
                    That(spots[group + "-BTN-r-BB-f"].Choices.Any(a => a.Move == Move.FourBet && a.To == 15),
                        "No forced fold for the opener");
                }
                var coldStudy = trial with { Defender = Seat.BTN, ColdFour = 23.8, Lines = [new(11.5,[23])] };
                var withCold = new Squeeze.OpeningField(projection, rules, sizing, opener, null, coldStudy);
                withCold.Train(3);
                var branches = withCold.Finish().Spots.ToDictionary(n => n.Id);
                foreach (var s in new[] { Seat.SB, Seat.BB })
                {
                    string path = group + "-BTN-r-" + s;
                    That(branches[path].Choices.Any(a => a.Move == Move.FourBet && a.To == 23.8),
                        "Only the new entrant has the cold 4-bet");
                    That(branches[path].Choices.Any(a => a.Move == Move.Jam), "Jam remains available");
                    string other = group + "-BTN-c-" + s;
                    That(branches[other].Choices.SequenceEqual(nodes[other].Choices), "Unchanged squeeze");
                }
                That(branches[group + "-BTN-r-BB-f"].Choices.Any(a => a.Move == Move.FourBet && a.To == 23),
                    "CO retains the studied 4-bet");
                That(branches[group + "-SB-r-BB"].Choices.SequenceEqual(nodes[group + "-SB-r-BB"].Choices),
                    "Unchanged cold 4-bet after the BTN folds");
            }
            That(sb.Actor == Seat.SB && sb.Choices[0].Next == bb.Id, "SB must act after BTN flat, before BB");
            Near(bb.Pot, sizing.Opens[(int)opener] * 2 + 1.5, 1e-10, "No double blind");
            // Direct enumeration independent of the SIMD projection. At this
            // node BB follows the SB fold, conditional on both earlier hands.
            int h = Array.IndexOf(Names, "A5s");
            var flat = nodes[group + "-BTN"];
            var aRange = result.Spots[0].Mix[1].ToArray();
            for (Seat d = opener + 1; d < Seat.BTN; d++)
            {
                var p = new double[Classes];
                Maths.Product(eq.Given, nodes[group + "-" + d].Mix[0], p);
                for (int i = 0; i < Classes; ++i) aRange[i] *= p[i];
            }
            var weights = projection.FoldWeights(sb.Mix[0]);
            double mass = 0, share = 0;
            for (int a = 0; a < Classes; a++)
            for (int b = 0; b < Classes; b++)
            {
                int k = ThreeWayChance.At(h, a, b);
                double w = projection.Table.Deals[k] * aRange[a] * flat.Mix[1][b] * weights[a * Classes + b];
                mass += w;
                share += w * projection.Table.Share[k];
            }
            Near(bb.Reach[h], mass / (Combos(h) * 1225d * 1128), 1e-10, "BB reach after two opponents");
            double pot = bb.Pot + bb.Facing - 1;
            Near(bb.Ev[1][h], share / mass * (pot - rules.Fee(pot)) - bb.Facing + 1, 1e-9, "Overcall EV");
        }
        Console.WriteLine($"{group} {nodes.Count} decisions, {count} steps in {clock.Elapsed.TotalSeconds:F3}s, open={result.OpenRate:P3}, gain={result.Gain:F7}bb");
    }

    private static void CompareRows(Projection compact, FoldCondition fold)
    {
        var dense = new Projection(compact.Eq, compact.Table, false);
        var x = new Range3();
        var y = new Range3();
        x.Set(Enumerable.Range(0, Classes).Select(i => (i % 7) / 7d).ToArray());
        y.Set(Enumerable.Range(0, Classes).Select(i => (i % 11) / 11d).ToArray());
        var a = new double[Classes];
        var b = new double[Classes];
        foreach (var third in new[] { -1, 0, 1, 2 })
        {
            var prior = third < 0 ? null : fold;
            dense.Probability(x, y, a, -2.3, prior, third);
            compact.Probability(x, y, b, -2.3, prior, third);
            That(a.SequenceEqual(b), "Packed deal masses");
            foreach (bool all in new[] { false, true })
            {
                var adjustment = all ? y.Weight : compact.Eq.Share;
                dense.Showdown(x, y, a, all, 22.4, 10.5, adjustment, prior, third);
                compact.Showdown(x, y, b, all, 22.4, 10.5, adjustment, prior, third);
                That(a.SequenceEqual(b), "Packed showdown values");
            }
        }
    }

    public static void Joint(Equity eq, string file, int count)
    {
        var chance = ThreeWayChance.Load(file, eq);
        var sizing = new Sizing([2, 2, 2.3, 2.5, 3], 3.2, 4.2, 4.4, 2.25, 2.5,
            Direct: new(100, [new(Seat.BTN, Seat.BB, 13, 27), new(Seat.BTN, Seat.SB, 12, 25)]));
        var rules = new Rules(100, .05, 4);
        var projection = new Projection(eq, chance);
        var tree = new Squeeze(projection, rules, sizing, Seat.BTN, Seat.SB, null, 5);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        tree.Train(count);
        var result = tree.Finish();
        var nodes = result.Spots.ToDictionary(n => n.Id);
        var btn = result.Spots[0];
        var sb = nodes[tree.ResponseId];
        var fold = nodes[sb.Id + "-f"];
        var call = nodes[sb.Id + "-c"];
        That(btn.Actor == Seat.BTN && btn.Choices[1].Move == Move.Open && sb.Actor == Seat.SB, "Initial order");
        Near(Mean(btn.Reach), 1, 1e-10, "First-in reach");
        Near(Mean(sb.Reach), result.OpenRate, 1e-10, "SB faces the learned BTN open");
        Near(Mean(fold.Reach), result.OpenRate * Engine.Frequency(sb, 0), 1e-10, "BB after SB folds");
        Near(fold.Pot, 4, 1e-12, "Folded SB remains in pot");
        Near(call.Pot, 6, 1e-12, "No extra blind when SB calls");
        Near(fold.Choices.Single(c => c.Move == Move.ThreeBet).To, 13, 1e-10, "BB 3-bet");
        Near(nodes[fold.Id + "-r-r"].Facing, 27, 1e-10, "Direct 4-bet amount");
        Near(nodes[sb.Id + "-r"].Facing, 12, 1e-10, "Direct SB 3-bet");
        Near(nodes[sb.Id + "-r-f-r"].Facing, 25, 1e-10, "Direct 4-bet vs SB");
        Near(nodes[sb.Id + "-r-c-r"].Facing, 27, 1e-10, "Cold call excludes direct 4-bet");
        Near(nodes[call.Id + "-r-r"].Facing, 28.1, 1e-10, "4-bet against squeeze keeps multiplier");
        Near(call.Choices.Single(c => c.Move == Move.Squeeze).To, 12.5, 1e-10, "BB squeeze");
        var plus = new Squeeze(projection, rules, sizing, Seat.BTN, Seat.SB, null, null);
        plus.Train(1);
        var revised = plus.Finish().Spots.ToDictionary(n => n.Id);
        Near(revised[fold.Id + "-r"].Facing, 13, 1e-10, "Unchanged direct BB amount");
        Near(revised[call.Id + "-r"].Facing, 15.5, 1e-10, "Squeeze plus one full call");
        Near(revised[call.Id + "-r-f"].Pot, 20.5, 1e-10, "SB facing new price after BTN folds");
        // Direct weighted sums over the BTN and folded SB. BB checkdown
        // equity must account for both hands and only the additional call.
        foreach (string name in new[] { "AA", "99", "A5s", "76o" })
        {
            int h = Array.IndexOf(Names, name);
            double mass = 0, share = 0;
            for (int v = 0; v < Classes; v++)
            for (int z = 0; z < Classes; z++)
            {
                int k = ThreeWayChance.At(h, v, z);
                double w = chance.Deals[k] * btn.Mix[1][v] * sb.Mix[0][z];
                mass += w;
                share += w * chance.Pair[k];
            }
            Near(fold.Reach[h], mass / (Combos(h) * 1225d * 1128), 1e-10, "BB blocker reach");
            Near(fold.Ev[1][h], share / mass * (5.5 - rules.Fee(5.5)) - 1.5, 1e-9, "BB call after SB folds");
            Near(btn.Ev[0][h], 0, 1e-10, "BTN may fold for free");
        }
        Console.WriteLine($"Joint {nodes.Count} decisions, {count} steps in {clock.Elapsed.TotalSeconds:F3}s, open={result.OpenRate:P3}, gain={result.Gain:F7}bb");
        static double Mean(double[] reach) => Enumerable.Range(0, Classes).Sum(i => Combos(i) * reach[i]) / Pairs;
    }

    public static void SqueezeProfile(Equity eq, string file, string input, int count, string[] options)
    {
        using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllBytes(input));
        var root = doc.RootElement;
        var open = root.GetProperty("nodes")[0].GetProperty("actions")[1].GetProperty("mix")
            .EnumerateArray().Select(x => x.GetDouble()).ToArray();
        var seat = Enum.Parse<Seat>(root.GetProperty("opener").GetString()!);
        var caller = seat == Seat.BTN ? Seat.SB : Seat.BTN;
        double dead = .5 - caller.Blind();
        var chance = ThreeWayChance.Load(file, eq);
        var projection = new Projection(eq, chance);
        var sizing = new Sizing([2, 2, 2.3, 2.5, 3], 3.2, 4.2, 4.4, 2.25, 2.5);
        var rules = new Rules(root.GetProperty("stack").GetInt32(), .05, 4);
        var tree = new Squeeze(projection, rules, sizing, seat, caller, open, 5);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Result result;
        if (options is [var runouts, var rounds, var warmup, var steps, var batch, var draws])
        {
            var data = Runouts.Load(runouts, eq);
            var boards = new ThreeBoards(data.Flops, 5, Console.WriteLine);
            var accuracy = new MultiAccuracy(int.Parse(rounds), int.Parse(warmup), count, 400, int.Parse(steps), int.Parse(batch), int.Parse(draws));
            Console.WriteLine($"Ready at {clock.Elapsed.TotalSeconds:F1}s");
            result = SqueezeEngine.Solve(tree, data, boards, accuracy, 5, (p, r) =>
            {
                var first = r.Spots[0];
                var blind = r.Spots.First(n => n.Id == tree.Id + "-c");
                Console.WriteLine($"{clock.Elapsed.TotalSeconds:F1}s round={p.Round} {caller} call {Engine.Frequency(first,1):P2}, {caller} 3B {Engine.Frequency(first,2):P2}, BB call {Engine.Frequency(blind,1):P2}, BB squeeze {Engine.Frequency(blind,2):P2}, gain {p.Gain:F6} delta {p.RangeDelta:P2}");
            });
        }
        else
        {
            tree.Train(count);
            result = tree.Finish();
        }
        Console.WriteLine($"{tree.Decisions} decisions, {count} iterations in {clock.Elapsed.TotalSeconds:F3}s, gain {result.Gain:F6}bb");
        var nodes = result.Spots.ToDictionary(n => n.Id);
        var firstIn = nodes[tree.Id];
        var bb = nodes[tree.Id + "-c"];
        var again = nodes[tree.Id + "-c-r"];
        var back = nodes[tree.Id + "-c-r-f"];
        var amount = sizing.Opens[(int)seat];
        That(firstIn.Actor == caller && bb.Actor == Seat.BB && again.Actor == seat && back.Actor == caller, "Action order");
        Near(firstIn.Facing - firstIn.Paid, amount - caller.Blind(), 1e-10, "Cold call accounts for blind");
        Near(bb.Pot, 2 * amount + 1 + dead, 1e-10, "Pot after cold call");
        Near(again.Pot, 7 * amount + dead, 1e-10, "Pot after squeeze");
        Near(back.Pot, again.Pot, 1e-10, "Opener's dead money");
        Near(back.Pot + back.Facing - back.Paid, 11 * amount + dead, 1e-10, "Pot when caller closes action");
        // Recompute the cold caller's decision versus a squeeze jam both when the opener
        // folds and when it calls. These sums do not use the vectorized solver.
        var jam = nodes[tree.Id + "-c-j"];
        foreach (int h in new[] { 0, 1, 28 })
        for (int called = 0; called <= 1; ++called)
        {
            var decision = nodes[jam.Id + (called == 1 ? "-c" : "-f")];
            double total = 0, win = 0;
            for (int v = 0; v < Classes; v++)
            for (int z = 0; z < Classes; z++)
            {
                int k = ThreeWayChance.At(h, v, z);
                double w = chance.Deals[k] * open[z] * jam.Mix[called][z] * bb.Mix[^1][v];
                total += w;
                win += w * (called == 1 ? chance.Share[k] : chance.Pair[k]);
            }
            double pot = dead + 2 * rules.Stack + (called == 1 ? rules.Stack : amount);
            double value = win / total * (pot - rules.Fee(pot)) - (rules.Stack - amount);
            Near(decision.Ev[1][h], value, 1e-8, "Caller vs jam");
            Near(decision.BestContinuation[1][h], value, 1e-8, "Last call has no subsequent action");
        }
        foreach (var n in result.Spots)
        {
            if (n.Id.Length <= tree.Id.Length + 6 && n.Id.StartsWith(tree.Id + "-c") || n == firstIn)
                Console.WriteLine($"{n.Id,-18} {n.Actor} {n.Pot:F1}bb reach={Mean(n.Reach):P3} {string.Join(" ", n.Choices.Select((a,i) => $"{a.Move} {Engine.Frequency(n,i):P2}"))}");
            for (int i = 0; i < n.Choices.Length; i++)
            {
                var a = n.Choices[i];
                for (int h = 0; h < Classes; h++)
                    That(n.BestContinuation[i][h] + 1e-8 >= n.Ev[i][h], "Best continuation is at least mean EV");
                if (a.Next == null) continue;
                var child = nodes[a.Next];
                Near(Mean(child.Reach), Mean(n.Reach) * Engine.Frequency(n, i), 1e-9, "Child probability " + a.Next);
            }
        }
        static double Mean(double[] reach) => Enumerable.Range(0, Classes).Sum(i => Combos(i) * reach[i]) / Pairs;
    }

    public static void Run(Equity eq, string cache)
    {
        var table = ThreeWayChance.Load(cache, eq);
        long total = table.Deals.Sum(x => (long)x);
        That(total == 1326L * 1225 * 1128, "Three players draw without replacement");
        int aa = Array.IndexOf(Names, "AA"), kk = Array.IndexOf(Names, "KK");
        That(table.Deals[ThreeWayChance.At(aa, aa, aa)] == 0, "Six aces impossible");
        That(table.Deals[ThreeWayChance.At(aa, kk, kk)] == 6 * 6, "All kings in play");
        int k = ThreeWayChance.At(aa, kk, kk);
        That(table.Pair[k] > eq.Share[aa * Classes + kk] + .07, "Dead kings affect HU equity");

        // Independently enumerate all boards for one fixed hand against every
        // pair of pocket kings. This exercises ties and the folded-hand effect.
        var first = All.First(h => h.Id == aa);
        long count = 0, part = 0, pair = 0;
        foreach (var second in All.Where(h => h.Id == kk))
        {
            var third = All.Single(h => h.Id == kk && (h.Mask & second.Mask) == 0);
            ulong hole = first.Mask | second.Mask | third.Mask;
            ulong[] deck = Enumerable.Range(0, 52).Select(i => 1UL << i).Where(c => (hole & c) == 0).ToArray();
            for (int a = 4; a < deck.Length; a++)
            for (int b = 3; b < a; b++)
            for (int c = 2; c < b; c++)
            for (int d = 1; d < c; d++)
            for (int e = 0; e < d; e++)
            {
                ulong board = deck[a] | deck[b] | deck[c] | deck[d] | deck[e];
                int x = HandRank.Evaluate(board | first.Mask);
                int y = HandRank.Evaluate(board | second.Mask);
                int z = HandRank.Evaluate(board | third.Mask);
                count++;
                if (x >= y && x >= z) part += 6 / (1 + (x == y ? 1 : 0) + (x == z ? 1 : 0));
                pair += x > y ? 2 : x == y ? 1 : 0;
            }
        }
        That(count == 6 * 1_370_754L, "C(46,5) boards per deal");
        double three = part / (6.0 * count), two = pair / (2.0 * count);
        Console.WriteLine($"AA vs KK vs KK: sample={table.Share[k]:P4} exact={three:P4}, one KK folds: sample={table.Pair[k]:P4} exact={two:P4}");
        Near(table.Share[k], three, 2.5 / Math.Sqrt(table.Samples), "Three-way showdown");
        Near(table.Pair[k], two, 2.5 / Math.Sqrt(table.Samples), "HU showdown with folded hand");
    }
}
