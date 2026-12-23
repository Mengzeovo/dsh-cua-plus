// 仅离线内存编译执行的组件探针：不建窗口、不装钩子、不发任何 Win32 输入。
using System.Diagnostics;
using System.Text.Json;

namespace DeepSeek.Cua.Windows {
  public static class D3NativeProbe {
    private static JsonElement Parse(JsonDocument doc, string json) => JsonDocument.Parse(json).RootElement;

    public static string RunAll() {
      var result = new Dictionary<string, object?>();
      result["windowActivity"] = WindowActivitySuite();
      result["operationPrepare"] = OperationPrepareSuite().GetAwaiter().GetResult();
      result["inputGap"] = InputGapSuite();
      return JsonSerializer.Serialize(result);
    }

    private static object WindowActivitySuite() {
      var B = 202; var A = 101; uint pidB = 102, pidA = 101; const int dur = 30000;
      // 1. A 外部输入与 B 自身 Dispatch 不通知 B 的 owner
      long clock = 1000;
      var ownA = Guid.NewGuid();
      var actA = new WindowActivity(() => clock);
      actA.Connect(ownA, dur, null);
      actA.Observe(ownA, "appB", B, pidB, () => Task.FromResult("tree")).GetAwaiter().GetResult();
      clock += 10;
      actA.External(A, pidA, clock);
      int afterAExternalTake = actA.Take(ownA).Length;
      actA.Dispatch(ownA, "appB", B, pidB);
      int afterSelfDispatchTake = actA.Take(ownA).Length;

      // 2. B 一次 watch 期间连续三次外部触碰
      var ownB = Guid.NewGuid();
      var actB = new WindowActivity(() => clock);
      actB.Connect(ownB, dur, null);
      actB.Observe(ownB, "appB", B, pidB, () => Task.FromResult("tree")).GetAwaiter().GetResult();
      clock += 10; actB.External(B, pidB, clock);
      clock += 10; actB.External(B, pidB, clock);
      clock += 10; actB.External(B, pidB, clock);
      var firstTake = actB.Take(ownB);
      int secondTakeCount = actB.Take(ownB).Length;
      clock += 10; actB.External(B, pidB, clock);
      int afterConsumedExternalTake = actB.Take(ownB).Length;
      actB.Observe(ownB, "appB", B, pidB, () => Task.FromResult("tree")).GetAwaiter().GetResult();
      clock += 10; actB.External(B, pidB, clock);
      int afterReobserveExternalTake = actB.Take(ownB).Length;

      // 3. 另一 Agent 介入的来源字段与 actor 自身不通知
      var ownerP = Guid.NewGuid(); var peerP = Guid.NewGuid();
      var actP = new WindowActivity(() => clock);
      actP.Connect(ownerP, dur, null); actP.Connect(peerP, dur, null);
      actP.Observe(ownerP, "appB", B, pidB, () => Task.FromResult("tree")).GetAwaiter().GetResult();
      clock += 10;
      actP.Dispatch(peerP, "appB", B, pidB);
      var pTake = actP.Take(ownerP);
      int peerSelfNoticeCount = actP.Take(peerP).Length;

      // 4. watch 过期后外部输入不产生通知
      var ownE = Guid.NewGuid(); long clockE = 1000;
      var actE = new WindowActivity(() => clockE);
      actE.Connect(ownE, dur, null);
      actE.Observe(ownE, "appB", B, pidB, () => Task.FromResult("tree")).GetAwaiter().GetResult();
      clockE += dur + 50;
      actE.External(B, pidB, clockE);
      int expiredNoticeCount = actE.Take(ownE).Length;

      // 5. reader 凭 readKey 读取 action owner 的队列，reader 自身 Duration=0 不装 watch
      var ownerR = Guid.NewGuid(); var readerR = Guid.NewGuid(); var rk = Guid.NewGuid();
      var actR = new WindowActivity(() => clock);
      actR.Connect(ownerR, dur, rk); actR.Connect(readerR, 0, null);
      actR.Observe(ownerR, "appB", B, pidB, () => Task.FromResult("tree")).GetAwaiter().GetResult();
      clock += 10; actR.External(B, pidB, clock);
      int readerTakeFromOwnerQueue = actR.Take(readerR, rk).Length;
      int ownerTakeAfterReaderDrain = actR.Take(ownerR).Length;

      // 6. 批内两步之间外部触碰 B：不在步间 Take（对应一次批内顺序执行），Step2 后 Take
      var ownerT = Guid.NewGuid(); long clockT = 1000;
      var actT = new WindowActivity(() => clockT);
      actT.Connect(ownerT, dur, null);
      actT.Observe(ownerT, "appB", B, pidB, () => Task.FromResult("tree")).GetAwaiter().GetResult();
      clockT = 1050; actT.Dispatch(ownerT, "appB", B, pidB);
      int step1OwnDispatchNotices = actT.Take(ownerT).Length;
      // 重新观察并写 step1（模拟步骤前读状态）
      clockT = 1080; actT.Observe(ownerT, "appB", B, pidB, () => Task.FromResult("tree")).GetAwaiter().GetResult();
      clockT = 1100; actT.Dispatch(ownerT, "appB", B, pidB);
      // 外部用户在 t=1200 触碰 B
      clockT = 1200; actT.External(B, pidB, clockT);
      // 批内不调用 Take，直接执行 Step2 派发
      clockT = 1300; actT.Dispatch(ownerT, "appB", B, pidB);
      var batchNotices = actT.Take(ownerT);

      return new {
        aOnly = new { afterAExternalTake, afterSelfDispatchTake },
        bMultiTouchAndTake = new {
          noticesAfterThreeHits = firstTake.Length,
          sources = firstTake.Select(n => n.Source).OrderBy(x => x).ToArray(),
          secondTakeCount, afterConsumedExternalTake, afterReobserveExternalTake,
        },
        peerAgent = new { ownerNoticeSource = pTake.Length > 0 ? pTake[0].Source : null, peerSelfNoticeCount },
        expiredWatch = new { expiredNoticeCount },
        readerKey = new { readerTakeFromOwnerQueue, ownerTakeAfterReaderDrain },
        batchTwoStep = new {
          step1OwnDispatchNotices,
          externalTouchClock = 1200L, step2DispatchClock = 1300L, step1ObserveClock = 1080L,
          takeAtBatchEndClock = 1301L,
          takeAtBatchEndCount = batchNotices.Length,
          takeAtBatchEnd = batchNotices.Select(n => new { n.AppHandle, n.WindowId, n.Source }).ToArray(),
        },
      };
    }

    private sealed class DummyOp { internal int Id = 1; }

    private static async Task<object> OperationPrepareSuite() {
      var obj = new Dictionary<string, object?>();
      {
        OperationPrepare? op = null;
        var flags = new List<bool>();
        op = new OperationPrepare(frame => { using var d = JsonDocument.Parse(JsonSerializer.Serialize(frame)); flags.Add(d.RootElement.GetProperty("wait").GetBoolean()); return Task.CompletedTask; });
        int performed = 0; var sw = Stopwatch.StartNew();
        var res = await OperationPrepare.Execute(op, "r1", 1250, () => TimeSpan.Zero, CancellationToken.None, w => w(),
          () => Task.FromResult(new DummyOp()), o => new PointerTarget(202, 10, 10, new PointerGesture.Click(1, 0)), o => { },
          o => { performed++; return Task.FromResult(1); });
        obj["pointerWaitTimeoutStillActs"] = new { performed, result = res, frameWaitFlags = flags.ToArray(), elapsedMs = sw.ElapsedMilliseconds };
      }
      {
        OperationPrepare? op = null;
        var flags = new List<bool>();
        op = new OperationPrepare(frame => { using var d = JsonDocument.Parse(JsonSerializer.Serialize(frame)); flags.Add(d.RootElement.GetProperty("wait").GetBoolean()); return Task.CompletedTask; });
        int performed = 0; var sw = Stopwatch.StartNew();
        await OperationPrepare.Execute(op, "r2", 10000, () => TimeSpan.Zero, CancellationToken.None, w => w(),
          () => Task.FromResult(new DummyOp()), o => (PointerTarget?)null, o => { },
          o => { performed++; return Task.FromResult(1); });
        obj["nonPointerDoesNotWait"] = new { performed, frameWaitFlags = flags.ToArray(), elapsedMs = sw.ElapsedMilliseconds };
      }
      {
        // 复刻 cua/src/index.ts 的 try/catch(logger.warn) + native-client.ts 的 observed.then(dispatch)
        OperationPrepare? op = null;
        int warnings = 0;
        op = new OperationPrepare(frame => {
          bool wait = false;
          using (var d = JsonDocument.Parse(JsonSerializer.Serialize(frame))) wait = d.RootElement.GetProperty("wait").GetBoolean();
          Action listener = () => throw new InvalidOperationException("listener veto attempt");
          try { listener(); } catch (InvalidOperationException) { warnings++; }
          if (wait) op!.Dispatch();
          return Task.CompletedTask;
        });
        int performed = 0; var sw = Stopwatch.StartNew();
        await OperationPrepare.Execute(op, "r3", 10000, () => TimeSpan.Zero, CancellationToken.None, w => w(),
          () => Task.FromResult(new DummyOp()), o => new PointerTarget(202, 10, 10, new PointerGesture.Click(1, 0)), o => { },
          o => { performed++; return Task.FromResult(1); });
        obj["listenerThrowStillDispatches"] = new { performed, loggedWarnings = warnings, elapsedMs = sw.ElapsedMilliseconds };
      }
      {
        OperationPrepare? op = null;
        op = new OperationPrepare(frame => { op!.Dispatch(); return Task.CompletedTask; });
        int performed = 0; string? errorCode = null;
        var before = new Win32.Rect { Left = 0, Top = 0, Right = 500, Bottom = 400 };
        var moved = new Win32.Rect { Left = 20, Top = 0, Right = 520, Bottom = 400 };
        try {
          await OperationPrepare.Execute(op, "r4", 10000, () => TimeSpan.Zero, CancellationToken.None, w => w(),
            () => Task.FromResult(new DummyOp()), o => new PointerTarget(202, 10, 10, new PointerGesture.Click(1, 0)),
            o => OperationPrepare.RequireUnchanged(before, 96, moved, 96),
            o => { performed++; return Task.FromResult(1); });
        } catch (NativeFailure f) { errorCode = f.Code; }
        obj["geometryChangedAfterWaitStops"] = new { performed, errorCode };
      }
      {
        OperationPrepare? op = null;
        op = new OperationPrepare(frame => Task.CompletedTask);
        int performed = 0; bool cancelled = false;
        using var cts = new CancellationTokenSource(40);
        try {
          await OperationPrepare.Execute(op, "r5", 10000, () => TimeSpan.Zero, cts.Token, w => w(),
            () => Task.FromResult(new DummyOp()), o => new PointerTarget(202, 10, 10, new PointerGesture.Click(1, 0)), o => { },
            o => { performed++; return Task.FromResult(1); });
        } catch (OperationCanceledException) { cancelled = true; }
        obj["cancellationDuringWaitStops"] = new { performed, cancelled };
      }
      return obj;
    }

    private static object InputGapSuite() {
      const string cfgJson = "{\"show\":\"off\",\"activate\":{\"quietForMs\":1000,\"maxWaitMs\":4000,\"events\":\"keyboard\"},\"useSystemInput\":{\"quietForMs\":500,\"maxWaitMs\":1000,\"events\":\"all\"}}";
      var docs = new List<JsonDocument>();
      JsonElement El(string json) { var d = JsonDocument.Parse(json); docs.Add(d); return d.RootElement; }
      var cfg = InputGapConfig.Parse(El(cfgJson));
      var specs = new (string key, string method, string p)[] {
        ("typeText", "typeText", "{}"),
        ("paste", "paste", "{}"),
        ("scroll", "scroll", "{\"useSystemInput\":false}"),
        ("setValue", "setValue", "{}"),
        ("invoke", "invoke", "{}"),
        ("clickWindow", "click", "{\"useSystemInput\":false}"),
        ("clickSystem", "click", "{\"useSystemInput\":true}"),
        ("keyUp", "sendKeyEvent", "{\"direction\":\"up\",\"useSystemInput\":true}"),
        ("keyDownSystem", "sendKeyEvent", "{\"direction\":\"down\",\"useSystemInput\":true}"),
        ("activate", "activate", "{}"),
        ("showOff", "show", "{}"),
      };
      var rows = new List<object>();
      foreach (var (key, method, p) in specs) {
        var pol = cfg.For(method, El(p));
        rows.Add(new { key, policy = pol == null ? null : new { quietForMs = pol.QuietForMs, maxWaitMs = pol.MaxWaitMs, events = pol.Events.ToString() } });
      }
      var result = new { rows };
      foreach (var d in docs) d.Dispose();
      return result;
    }
  }
}