using NpSolver;
using static Check;

static class RoundChecks
{
    public static void Run(Equity eq, string hu, string tri)
    {
        var rules = new Rules(100, .05, 4);
        var sizes = new Sizing([2, 2, 2.3, 2.5, 3], 3.2, 4.2, 4.4, 2.25, 2.5, 4);
        var data = Runouts.Load(hu, eq);
        var projection = new Projection(eq, ThreeWayChance.Load(tri, eq));
        var boards = new ThreeBoards(data.Flops, 2, Console.WriteLine);
        var accuracy = new MultiAccuracy(2, 5, 9, 3, 4, 24, 32);
        var file = Path.Combine(Path.GetTempPath(), $"np-test-{Guid.NewGuid():N}.bin");
        try
        {
            Compare("basic", (cp, step) => Engine.Solve(eq, rules, sizes, Seat.SB, data,
                new Accuracy(8, 3, 2, .6), 1, step, checkpoint: cp));
            Compare("joint", (cp, step) => SqueezeEngine.Solve(
                new Squeeze(projection, rules, sizes, Seat.BTN, Seat.SB, null, null), data, boards,
                accuracy, 1, step, checkpoint: cp));
            Compare("field", (cp, step) => new Squeeze.OpeningField(projection, rules, sizes, Seat.CO, null)
                .Solve(data, boards, accuracy, 1, step, checkpoint: cp));

            var range = Enumerable.Range(0, Cards.Classes).Select(h => (h % 11) * .08).ToArray();
            var forced = new DirectStudy(Seat.BTN, range, [new(7.5, [15])]) { ForceFolds = ForcedFolds.Both };
            // SB's lane now has zero non-all-in calls to reprice.
            Compare("forced", (cp, step) => new Squeeze.OpeningField(projection, rules, sizes, Seat.CO, null, forced)
                .Solve(data, boards, accuracy, 1, step, checkpoint: cp));
            var batch = new Squeeze.OpeningField.SizeBatch(projection, rules, sizes, Seat.CO, null,
                range, data, boards, accuracy);
            batch.Solve(new DirectStudy(Seat.BB, range, [new(10, [20])]), 1);
            That(batch.Ready, "Complete prefix available");
            var trial = new DirectStudy(Seat.SB, range, [new(11.5, [23, 25]), new(9.5, [21])]);
            var control = new List<Progress>();
            var full = new Squeeze.OpeningField(projection, rules, sizes, Seat.CO, null, trial)
                .Solve(data, boards, accuracy, 1, (p, _) => control.Add(p));
            var shared = new RoundCheckpoint(file, "shared");
            Same(full, batch.Solve(trial, 1, checkpoint: shared));
            That(control.SequenceEqual(shared.History), "prefix preserves gain and changes in strategy");
            var standalone = new RoundCheckpoint(file, "shared");
            Same(full, new Squeeze.OpeningField(projection, rules, sizes, Seat.CO, null, trial)
                .Solve(data, boards, accuracy, 1, (p, _) => That(p.Round == 2, "shared checkpoint"),
                       checkpoint: standalone));
            standalone.Complete();

            // The live game is untouched if a partial file or a checkpoint
            // from a different problem is present.
            RoundCheckpoint.Prices[] price = [new([[1, 2]], 2)];
            var good = new RoundCheckpoint(file, "first");
            good.Record(new(0, 0, 0, 0, 0), 2, price);
            good.Record(new(1, 0, 0, 0, 0), 2, price);
            price[0].Values[0]![0] = 3;
            That(new RoundCheckpoint(file, "other").Restore(price, 2) == 0, "mismatched key");
            That(new RoundCheckpoint(file, "first").Restore(price, 3) == 0, "mismatched rounds");
            using (var fs = File.OpenWrite(file)) fs.SetLength(fs.Length - 4);
            That(new RoundCheckpoint(file, "first").Restore(price, 2) == 0, "truncated snapshot");
            That(price[0].Values[0]![0] == 3, "no mutation on failed restore");
            Console.WriteLine("Round checkpoints passed.");
        }
        finally { File.Delete(file); }

        void Compare(string id, Func<RoundCheckpoint, Action<Progress, Result>, Result> solve)
        {
            var before = new RoundCheckpoint(file, id, Console.WriteLine);
            var expected = solve(before, (_, _) => { });
            var after = new RoundCheckpoint(file, id, Console.WriteLine);
            int callbacks = 0;
            var actual = solve(after, (p, _) => { That(p.Round == 2, "earlier round repeated"); ++callbacks; });
            That(callbacks == 1 && before.History.SequenceEqual(after.History), "round history");
            Same(expected, actual);
            after.Complete();
            That(!File.Exists(file), "clean up after saving final output");
        }

        static void Same(Result expected, Result actual)
        {
            That(expected.OpenRate == actual.OpenRate && expected.Gain == actual.Gain, "same values");
            That(expected.Spots.Count == actual.Spots.Count, "number of decisions");
            foreach (var (a, b) in expected.Spots.Zip(actual.Spots))
            {
                That(a.Id == b.Id && a.Reach.SequenceEqual(b.Reach) && a.Choices.SequenceEqual(b.Choices),
                    "restored reaches and edges");
                foreach (var i in Enumerable.Range(0, a.Choices.Length))
                    That(a.Mix[i].SequenceEqual(b.Mix[i]) && a.Ev[i].SequenceEqual(b.Ev[i]) &&
                        a.BestContinuation[i].SequenceEqual(b.BestContinuation[i]),
                        "restored frequencies and EV at " + a.Id);
            }
        }
    }
}
