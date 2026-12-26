namespace NpSolver;

using static Cards;
using static Maths;

public sealed partial class Squeeze
{
    // One first-in decision, then every remaining seat in order. After two
    // opponents enter, action closes to uncommitted seats. Marginalize prior
    // folds given the opener alone until a second hand enters, then given both
    // live hands. The three seats at each showdown share a legal six-card deal.
    public sealed partial class OpeningField
    {
        // A response to the open is one information set. The subtrees for the
        // next seat to enter must share its strategy, even when that seat folds.
        private sealed class Response
        {
            public readonly Squeeze[] Lanes;
            public Seat Seat => Lanes[0].seats[1];
            public Node Root => Lanes[0].root;
            public readonly double[] Prior = new double[Classes], Opened = new double[Classes];

            public Response(Squeeze[] lanes)
            {
                Lanes = lanes;
                foreach (var lane in lanes)
                {
                    lane.priorToResponse = Prior;
                    lane.root.Policy = Root.Policy;
                    if (lane == lanes[0]) continue;
                    for (int a = 1; a < Root.Policy.Count; a++)
                        lane.root.Edges[a].Child!.Prior = new();
                }
            }
        }

        private readonly Projection projection;
        private readonly FoldProjector projector;
        private readonly Seat opener;
        private readonly DirectStudy? study;
        private Response[] responses;
        private readonly Strategy first = new(2);
        private readonly double[] scratch = new double[Classes];
        private int step;
        private bool finished;
        public static string Group(Seat opener) => opener + ".field";

        public OpeningField(Projection projection, Rules rules, Sizing sizes, Seat opener, double? squeezeMultiple,
            DirectStudy? study = null)
        {
            if (opener < Seat.UTG || opener > Seat.BTN) throw new ArgumentOutOfRangeException(nameof(opener));
            this.projection = projection;
            this.opener = opener;
            this.study = study;
            study?.Check(rules.Stack, opener, sizes.Opens[(int)opener]);
            if (study is { Flat: false } or { SwapPosition: true })
                throw new ArgumentException("The field requires natural postflop order and flats.");
            projector = new(projection);
            var order = Enum.GetValues<Seat>();
            responses = order.Where(d => d > opener && d < Seat.BB).Select(d =>
                new Response(order.Where(e => e > d).Select(e =>
                    new Squeeze(projection, rules, sizes, opener, d, One, squeezeMultiple, e, study)).ToArray())).ToArray();
            Prepare();
        }

        private OpeningField(OpeningField previous, Response[] next)
        {
            projection = previous.projection;
            projector = previous.projector;
            opener = previous.opener;
            study = previous.study;
            capture = previous.capture;
            replay = previous.replay;
            round = previous.round + 1;
            responses = next;
            Prepare();
        }

        private void Prepare()
        {
            if (study != null)
                for (int h = 0; h < Classes; ++h)
                {
                    first.Play[0][h] = 1 - study.Opening[h];
                    first.Play[1][h] = study.Opening[h];
                }
            foreach (var r in responses)
                for (int i = 1; i < r.Lanes.Length; ++i) Advance(r.Lanes[i - 1], r.Lanes[i]);
        }

        // The next candidate acts only after the preceding candidate folds.
        private void Advance(Squeeze before, Squeeze after)
        {
            for (int a = 1; a < before.root.Edges.Length; a++)
            {
                var decision = before.root.Edges[a].Child!;
                projector.Project(decision.Policy.Play[0], decision.Prior, after.root.Edges[a].Child!.Prior!);
            }
        }

        private double Opening(Pass pass)
        {
            BeginOpening(pass);
            foreach (var r in responses)
            {
                CaptureOpening(r.Seat, pass);
                scratch.CopyTo(r.Prior, 0);
                foreach (var lane in r.Lanes)
                {
                    lane.iterations = step;
                    lane.ranges[0].Set(first.Play[1]);
                    lane.Visit(lane.root, 0, pass, lane.output);
                    for (int h = 0; h < Classes; h++) first.Value[1][h] += lane.output[h] * r.Prior[h];
                }
                Product(projection.Eq.Given, r.Root.Policy.Play[0], scratch);
                for (int h = 0; h < Classes; h++) scratch[h] *= r.Prior[h];
            }
            for (int h = 0; h < Classes; h++)
                scratch[h] = pass == Pass.Best && study == null ? Math.Max(0, first.Value[1][h]) : first.Value[1][h] * first.Play[1][h];
            if (pass == Pass.Train && study == null) first.DiscountedUpdate(One, scratch, step);
            return Mean(scratch);
        }

        // Sum the counterfactual values from all possible third seats *before*
        // updating the first responder. A fold costs nothing at this decision.
        private double Reply(Response r, Pass pass)
        {
            var n = r.Root;
            var s = n.Policy;
            for (int h = 0; h < Classes; h++) r.Opened[h] = first.Play[1][h] * r.Prior[h];
            foreach (var lane in r.Lanes) lane.ranges[0].Set(r.Opened);
            Array.Clear(scratch);
            for (int a = 1; a < s.Count; ++a)
            {
                var value = s.Value[a];
                Array.Clear(value);
                foreach (var lane in r.Lanes)
                {
                    var saved = lane.ranges[1];
                    lane.root.Scaled.Set(s.Play[a]);
                    lane.ranges[1] = lane.root.Scaled;
                    lane.Visit(lane.root.Edges[a].Child!, 1, pass, lane.output);
                    lane.ranges[1] = saved;
                    for (int h = 0; h < Classes; ++h) value[h] += lane.output[h];
                }
                for (int h = 0; h < Classes; ++h)
                    scratch[h] = pass == Pass.Best ? Math.Max(scratch[h], value[h]) : scratch[h] + value[h] * s.Play[a][h];
            }
            if (pass == Pass.Train) s.DiscountedUpdate(One, scratch, step);
            if (pass == Pass.Report)
            {
                Product(projection.Eq.Given, r.Opened, n.Reach);
                Array.Fill(n.Own, 1);
                for (int h = 0; h < Classes; h++) s.Normalize(h, n.Reach[h], 0, 0, true);
            }
            double result = Mean(scratch);
            for (int i = 0; i < r.Lanes.Length; ++i)
            {
                var lane = r.Lanes[i];
                lane.Visit(lane.root, 2, pass, lane.output);
                result += Mean(lane.output);
                if (pass == Pass.Train && i + 1 < r.Lanes.Length) Advance(lane, r.Lanes[i + 1]);
            }
            return result;
        }

        private double Traverse(Pass pass)
        {
            double result = Opening(pass);
            int index = pass == Pass.Best ? 0 : 1;
            if (pass != Pass.Train && replay != null)
                foreach (double v in replay[round].EarlierValues[index]) result += v;
            var previous = pass != Pass.Train && capture != null ? new List<double>() : null;
            foreach (var r in responses)
            {
                if (previous != null && capture!.TryGetValue(r.Seat, out var rows))
                    rows[round].EarlierValues[index] = previous.ToArray();
                double value = Reply(r, pass);
                previous?.Add(value);
                result += value;
            }
            return result;
        }

        public void Train(int steps, CancellationToken cancel = default)
        {
            if (finished) throw new InvalidOperationException("Already finalized.");
            ArgumentOutOfRangeException.ThrowIfNegativeOrZero(steps);
            for (int i = 0; i < steps; i++)
            {
                cancel.ThrowIfCancellationRequested();
                step++;
                Traverse(Pass.Train);
            }
        }

        public Result Finish()
        {
            if (finished || step == 0) throw new InvalidOperationException("Train before finalizing once.");
            finished = true;
            var lanes = responses.SelectMany(r => r.Lanes).ToArray();
            var policies = lanes.SelectMany(l => l.nodes).Select(n => n.Policy).Append(first).Distinct().ToList();
            foreach (var p in policies) p.SetPlay(p.Average());
            Prepare();
            double best = Traverse(Pass.Best);
            foreach (var p in policies) p.CaptureBest();
            double gain = best - Traverse(Pass.Report);
            if (gain < -1e-8) throw new InvalidOperationException("Negative field gain.");
            var firstReply = responses[0].Root;
            var spots = new List<Spot> {
                new(Group(opener), opener, null, 1, 0, 1, 1.5 + lanes[0].rules.Dead,
                    [new(Move.Fold, 0, null), new(Move.Open, firstReply.Facing, Group(opener) + "-" + (opener + 1))],
                    first.Play, first.Value, One, One, first.BestContinuation)
            };
            if (replay != null) spots.AddRange(replay[round].Spots);
            foreach (var r in responses)
            foreach (var lane in r.Lanes)
            {
                lane.finalized = true;
                foreach (var n in lane.nodes)
                {
                    if (n == lane.root && n != r.Root) continue;
                    spots.Add(new(n.Id, lane.seats[n.Actor], lane.seats[1], n.Level, n.Paid, n.Facing, n.Pot,
                        n.Edges.Select(e => e.Action).ToArray(), n.Policy.Play, n.Policy.Value, n.Reach, n.Own,
                        n.Policy.BestContinuation));
                }
            }
            return new(opener, step, gain, Mean(first.Play[1]), spots);
        }

        private (OpeningField Tree, double Gain) Refine(Runouts data, ThreeBoards boards, MultiAccuracy accuracy,
            double blend, int round, int workers, CancellationToken cancel)
        {
            var all = responses.SelectMany(r => r.Lanes).ToArray();
            var next = new Squeeze[all.Length];
            var gains = new double[all.Length];
            int outer = Math.Min(workers, all.Length);
            Parallel.For(0, all.Length, new ParallelOptions { MaxDegreeOfParallelism = outer, CancellationToken = cancel }, i =>
            {
                (next[i], gains[i]) = all[i].Refine(data, boards, accuracy, blend, round, workers / outer, cancel);
            });
            var groups = next.GroupBy(t => t.seats[1]).Select(l => new Response(l.ToArray())).ToArray();
            if (capture != null)
                foreach (var (seat, rows) in capture)
                    rows[round].PostGain = gains.TakeWhile((_, i) => all[i].seats[1] < seat).Max();
            return (new(this, groups), Math.Max(gains.Max(), replay?[round].PostGain ?? 0));
        }

        private IEnumerable<RoundCheckpoint.Prices> Prices()
        {
            var active = responses.SelectMany(r => r.Lanes).SelectMany(lane => lane.Prices());
            return replay == null || round == 0 ? active : replay[round].Calls.Concat(active);
        }

        public Result Solve(Runouts data, ThreeBoards boards, MultiAccuracy accuracy, int workers,
            Action<Progress, Result>? onRound = null, CancellationToken cancel = default, RoundCheckpoint? checkpoint = null)
        {
            accuracy.Check();
            var tree = this;
            int start = checkpoint?.Restore(tree.Prices(), accuracy.Rounds) ?? 0;
            tree.BeginStudy(start);
            tree.Train(accuracy.Warmup, cancel);
            var result = tree.Finish();
            void Report(Progress progress)
            {
                tree.SavePrefix(result, progress.Round > 0 && progress.Round < accuracy.Rounds);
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
                double delta = 0;
                if (study != null) delta = study.Delta(result, previous);
                else for (int h = 0; h < Classes; h++)
                    delta += Combos(h) * Math.Abs(previous.Spots[0].Mix[1][h] - result.Spots[0].Mix[1][h]) / Pairs;
                Report(new(round, result.OpenRate, result.Gain, gain, delta));
            }
            return result;
        }
    }
}
