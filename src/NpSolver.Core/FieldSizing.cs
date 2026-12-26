namespace NpSolver;

public sealed partial class Squeeze
{
    public sealed partial class OpeningField
    {
        // With the opening strategy locked, a different direct 3-bet at D
        // cannot affect the subtree where someone before D already entered:
        // all squeezes and cold raises still use their original sizes. At a
        // fold the player leaves with zero, independent of the rest of play.
        // Retain the complete SB/BB lane even for a BB study: SB's actual
        // folded hand conditions the BB and the opener's payoffs there.
        public sealed class SizeBatch(Projection projection, Rules rules, Sizing sizes, Seat opener,
            double? squeezeMultiple, double[] opening, Runouts data, ThreeBoards boards, MultiAccuracy accuracy)
        {
            private Dictionary<Seat, Prefix[]>? ready;
            private int recording, reused;
            public bool Ready => Volatile.Read(ref ready) != null;
            public int Reused => Volatile.Read(ref reused);

            public Result Solve(DirectStudy trial, int workers, Action<Progress, Result>? onRound = null,
                CancellationToken cancel = default, RoundCheckpoint? checkpoint = null)
            {
                if (!trial.Opening.SequenceEqual(opening)) throw new ArgumentException("Different opening strategy.");
                var game = new OpeningField(projection, rules, sizes, opener, squeezeMultiple, trial);
                Seat start = trial.Defender == Seat.BB ? Seat.SB : trial.Defender;
                if (start > opener + 1)
                {
                    if (Volatile.Read(ref ready) is { } saved)
                    {
                        game.replay = saved[start];
                        Interlocked.Increment(ref reused);
                    }
                    else if (start == Seat.SB && Interlocked.CompareExchange(ref recording, 1, 0) == 0)
                    {
                        // Publish only after a complete run. Concurrent cases
                        // that start before publication solve independently.
                        try
                        {
                            game.capture = Enum.GetValues<Seat>().Where(s => s > opener + 1 && s <= start)
                                .ToDictionary(s => s, s => Enumerable.Range(0, accuracy.Rounds + 1)
                                    .Select(_ => new Prefix(s)).ToArray());
                            var result = game.Solve(data, boards, accuracy, workers, onRound, cancel, checkpoint);
                            if (game.capture != null) Volatile.Write(ref ready, game.capture);
                            return result;
                        }
                        finally { Volatile.Write(ref recording, 0); }
                    }
                }
                return game.Solve(data, boards, accuracy, workers, onRound, cancel, checkpoint);
            }
        }

        private sealed class Prefix(Seat start)
        {
            public Seat Start => start;
            public readonly List<double[]> Priors = [];
            public readonly double[][] OpeningValues = new double[2][];
            public readonly double[][] EarlierValues = new double[2][];
            public double PostGain;
            public Spot[] Spots = [];
            public RoundCheckpoint.Prices[] Calls = [];
        }

        private Dictionary<Seat, Prefix[]>? capture;
        private Prefix[]? replay;
        private int round;

        private void BeginStudy(int start)
        {
            // Restore a full checkpoint before skipping any seats. A resumed
            // run lacks the initial iterations and cannot become a recording.
            if (start > 0) capture = null;
            round = start;
            if (replay != null) responses = responses.Where(r => r.Seat >= replay[round].Start).ToArray();
        }

        private void SavePrefix(Result result, bool keepPrices)
        {
            if (capture == null) return;
            foreach (var (seat, rows) in capture)
            {
                var row = rows[round];
                row.Spots = result.Spots.Where(n => n.Defender < seat).ToArray();
                // Share immutable payoff arrays so the checkpoint can be
                // resumed independently, even in an entirely different batch.
                if (keepPrices) row.Calls = responses.TakeWhile(r => r.Seat < seat)
                    .SelectMany(r => r.Lanes).SelectMany(l => l.Prices()).ToArray();
            }
        }

        private void BeginOpening(Pass pass)
        {
            if (replay != null)
            {
                var row = replay[round];
                row.Priors[pass == Pass.Train ? step - 1 : step].CopyTo(scratch, 0);
                if (pass != Pass.Train)
                {
                    row.OpeningValues[pass == Pass.Best ? 0 : 1].CopyTo(first.Value[1], 0);
                    return;
                }
            }
            else Array.Fill(scratch, 1);
            Array.Clear(first.Value[1]);
        }

        private void CaptureOpening(Seat seat, Pass pass)
        {
            if (capture == null || !capture.TryGetValue(seat, out var rows)) return;
            var row = rows[round];
            // Both final traversals use the exact same averaged fold policies.
            if (pass != Pass.Report) row.Priors.Add(scratch.ToArray());
            if (pass != Pass.Train) row.OpeningValues[pass == Pass.Best ? 0 : 1] = first.Value[1].ToArray();
        }
    }
}
