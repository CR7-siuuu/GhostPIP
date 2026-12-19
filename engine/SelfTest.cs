using System.Buffers.Binary;
using System.Text;
using System.Text.Json;

namespace GhostPiP.Engine;

public static class SelfTest
{
    public static int Run(string[] args)
    {
        try
        {
            string vectorsPath = ResolveSharedPath("dodge-vectors.json", args.Length >= 2 ? args[1] : null);
            int vectorPassed = RunDodgeVectorTests(vectorsPath);
            int unitPassed = RunUnitTests();

            Console.WriteLine($"[SelfTest] PASS: {vectorPassed}/{vectorPassed} dodge vectors, {unitPassed}/{unitPassed} unit suites.");
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[SelfTest] FAIL: {ex.Message}");
            return 1;
        }
    }

    private static string ResolveSharedPath(string fileName, string? explicitPath = null)
    {
        if (!string.IsNullOrWhiteSpace(explicitPath) && File.Exists(explicitPath))
            return Path.GetFullPath(explicitPath);

        foreach (string start in new[] { Environment.CurrentDirectory, AppContext.BaseDirectory })
        {
            DirectoryInfo? dir = new(start);
            while (dir is not null)
            {
                string candidate = Path.Combine(dir.FullName, "shared", fileName);
                if (File.Exists(candidate))
                    return candidate;
                dir = dir.Parent;
            }
        }

        throw new FileNotFoundException($"Could not find shared/{fileName}.");
    }

    private static int RunDodgeVectorTests(string path)
    {
        byte[] bytes = File.ReadAllBytes(path);
        using var doc = JsonDocument.Parse(bytes);
        var cases = doc.RootElement.GetProperty("cases");
        int passed = 0;

        foreach (var testCase in cases.EnumerateArray())
        {
            string name = testCase.GetProperty("name").GetString() ?? "<unnamed>";
            string fn = testCase.GetProperty("fn").GetString() ?? "";

            switch (fn)
            {
                case "step":
                    RunStepVector(name, testCase);
                    break;

                case "isValidDodge":
                    RunIsValidDodgeVector(name, testCase);
                    break;

                case "cornerRect":
                    RunCornerRectVector(name, testCase);
                    break;

                case "nearestCorner":
                    RunNearestCornerVector(name, testCase);
                    break;

                default:
                    throw new InvalidOperationException($"Unknown vector fn '{fn}' in '{name}'.");
            }

            passed++;
        }

        return passed;
    }

    private static void RunStepVector(string name, JsonElement testCase)
    {
        var cfgEl = testCase.GetProperty("cfg");
        var allowed = new List<string>();
        foreach (var item in cfgEl.GetProperty("allowed").EnumerateArray())
            allowed.Add(item.GetString()!);

        var cfg = new DodgeConfig(
            Enabled: cfgEl.GetProperty("enabled").GetBoolean(),
            Axis: cfgEl.GetProperty("axis").GetString()!,
            Allowed: allowed.ToArray(),
            Home: cfgEl.GetProperty("home").GetString()!,
            AutoReturn: cfgEl.GetProperty("autoReturn").GetBoolean(),
            ReturnDelayMs: cfgEl.GetProperty("returnDelayMs").GetInt32(),
            MarginPx: cfgEl.GetProperty("marginPx").GetInt32(),
            EdgeInsetPx: cfgEl.GetProperty("edgeInsetPx").GetInt32(),
            HoverDelayMs: cfgEl.GetProperty("hoverDelayMs").GetInt32(),
            CooldownMs: cfgEl.GetProperty("cooldownMs").GetInt32(),
            Style: cfgEl.GetProperty("style").GetString()!,
            IgnoreScreenEdgePx: cfgEl.GetProperty("ignoreScreenEdgePx").GetInt32()
        );

        var startEl = testCase.GetProperty("start");
        var state = DodgeSolver.InitialState(startEl.GetProperty("corner").GetString()!);
        if (startEl.TryGetProperty("faded", out var fadedEl))
            state = state with { Faded = fadedEl.GetBoolean() };
        if (startEl.TryGetProperty("hoverSince", out var hoverEl) && hoverEl.ValueKind == JsonValueKind.Number)
            state = state with { HoverSince = hoverEl.GetDouble() };
        if (startEl.TryGetProperty("lastMoveAt", out var moveEl) && moveEl.ValueKind == JsonValueKind.Number)
            state = state with { LastMoveAt = moveEl.GetDouble() };
        if (startEl.TryGetProperty("outsideHomeSince", out var outEl) && outEl.ValueKind == JsonValueKind.Number)
            state = state with { OutsideHomeSince = outEl.GetDouble() };

        int stepIdx = 0;
        foreach (var stepEl in testCase.GetProperty("steps").EnumerateArray())
        {
            var inputEl = stepEl.GetProperty("input");
            double now = inputEl.GetProperty("now").GetDouble();
            DodgePoint? cursor = null;
            if (inputEl.TryGetProperty("cursor", out var curEl) && curEl.ValueKind == JsonValueKind.Object)
            {
                cursor = new DodgePoint(curEl.GetProperty("x").GetInt32(), curEl.GetProperty("y").GetInt32());
            }

            var sizeEl = inputEl.GetProperty("size");
            var size = new DodgeSize(sizeEl.GetProperty("w").GetInt32(), sizeEl.GetProperty("h").GetInt32());
            var area = ParseRect(inputEl.GetProperty("area"));
            DodgeRect? customRect = null;
            if (inputEl.TryGetProperty("rect", out var rectEl) && rectEl.ValueKind == JsonValueKind.Object)
                customRect = ParseRect(rectEl);

            var res = DodgeSolver.Step(state, new DodgeInput(now, cursor, size, area, customRect), cfg);
            state = res.State;

            var expectEl = stepEl.GetProperty("expect");
            var expectAct = expectEl.GetProperty("action");
            string expType = expectAct.GetProperty("type").GetString()!;
            Assert(res.Action.Type == expType, $"{name} [step {stepIdx}]: expected action.type={expType}, got {res.Action.Type}");

            if (expectAct.TryGetProperty("corner", out var expActCorner))
            {
                string c = expActCorner.GetString()!;
                Assert(res.Action.Corner == c, $"{name} [step {stepIdx}]: expected action.corner={c}, got {res.Action.Corner}");
            }

            if (expectAct.TryGetProperty("on", out var expActOn))
            {
                bool on = expActOn.GetBoolean();
                Assert(res.Action.On == on, $"{name} [step {stepIdx}]: expected action.on={on}, got {res.Action.On}");
            }

            string expCorner = expectEl.GetProperty("corner").GetString()!;
            Assert(state.Corner == expCorner, $"{name} [step {stepIdx}]: expected state.Corner={expCorner}, got {state.Corner}");

            if (expectEl.TryGetProperty("faded", out var expFaded))
            {
                bool f = expFaded.GetBoolean();
                Assert(state.Faded == f, $"{name} [step {stepIdx}]: expected state.Faded={f}, got {state.Faded}");
            }

            stepIdx++;
        }
    }

    private static void RunIsValidDodgeVector(string name, JsonElement testCase)
    {
        var argsEl = testCase.GetProperty("args");
        var allowed = new List<string>();
        foreach (var item in argsEl[0].EnumerateArray())
            allowed.Add(item.GetString()!);
        string axis = argsEl[1].GetString()!;
        string home = argsEl[2].GetString()!;
        bool expected = testCase.GetProperty("expect").GetBoolean();
        bool actual = DodgeSolver.IsValidDodge(allowed, axis, home);
        Assert(actual == expected, $"{name}: expected {expected}, got {actual}");
    }

    private static void RunCornerRectVector(string name, JsonElement testCase)
    {
        var argsEl = testCase.GetProperty("args");
        string corner = argsEl[0].GetString()!;
        var size = new DodgeSize(argsEl[1].GetProperty("w").GetInt32(), argsEl[1].GetProperty("h").GetInt32());
        var area = ParseRect(argsEl[2]);
        int inset = argsEl[3].GetInt32();
        var expected = ParseRect(testCase.GetProperty("expect"));
        var actual = DodgeSolver.CornerRect(corner, size, area, inset);
        Assert(actual == expected, $"{name}: expected {expected}, got {actual}");
    }

    private static void RunNearestCornerVector(string name, JsonElement testCase)
    {
        var argsEl = testCase.GetProperty("args");
        var rect = ParseRect(argsEl[0]);
        var area = ParseRect(argsEl[1]);
        string expected = testCase.GetProperty("expect").GetString()!;
        string actual = DodgeSolver.NearestCorner(rect, area);
        Assert(actual == expected, $"{name}: expected {expected}, got {actual}");
    }

    private static DodgeRect ParseRect(JsonElement el) =>
        new(
            el.GetProperty("l").GetInt32(),
            el.GetProperty("t").GetInt32(),
            el.GetProperty("r").GetInt32(),
            el.GetProperty("b").GetInt32()
        );

    private static int RunUnitTests()
    {
        int suites = 0;

        TestHoldStateMachine();
        suites++;

        TestProtocol();
        suites++;

        TestProfileProtocol();
        suites++;

        TestAutoProfiles();
        suites++;

        TestProtectedDodge();
        suites++;

        TestHotkeys();
        suites++;

        TestNativeMessaging();
        suites++;

        TestGhostStyleAlpha();
        suites++;

        TestMultiWindowHelpers();
        suites++;

        TestPendingOpenTimeout();
        suites++;

        TestPointerSession();
        suites++;

        TestDpi();
        suites++;

        TestSubtitleOverlayRasterizer();
        suites++;

        return suites;
    }

    private static void TestHoldStateMachine()
    {
        var sm = new HoldStateMachine();
        Assert(sm.State == HoldState.Ghost, "Initial HoldState must be Ghost");

        var r1 = sm.Step(holdDown: false, lButtonDown: false);
        Assert(r1 is { State: HoldState.Ghost, IsInteractive: false, DragEnded: false }, "Ghost idle");

        var r2 = sm.Step(holdDown: true, lButtonDown: false);
        Assert(r2 is { State: HoldState.Interact, IsInteractive: true, DragEnded: false }, "Ghost -> Interact");

        var r3 = sm.Step(holdDown: true, lButtonDown: true);
        Assert(r3 is { State: HoldState.Dragging, IsInteractive: true, DragEnded: false }, "Interact -> Dragging");

        var r4 = sm.Step(holdDown: false, lButtonDown: true);
        Assert(r4 is { State: HoldState.Dragging, IsInteractive: true, DragEnded: false }, "Dragging persists when hold released mid-drag");

        var r5 = sm.Step(holdDown: false, lButtonDown: false);
        Assert(r5 is { State: HoldState.Ghost, IsInteractive: false, DragEnded: true }, "Dragging -> Ghost on LButton release with DragEnded=true");

        sm.Step(holdDown: true, lButtonDown: false);
        sm.Step(holdDown: true, lButtonDown: true);
        var r6 = sm.Step(holdDown: true, lButtonDown: false);
        Assert(r6 is { State: HoldState.Interact, IsInteractive: true, DragEnded: true }, "Dragging -> Interact when hold kept down");
    }

    private static void TestProtocol()
    {
        const string validStateJson = """
        {
          "v": 1,
          "type": "STATE",
          "settings": {
            "clickThrough": true,
            "opacity": 1.5,
            "dodge": {
              "enabled": true,
              "axis": "free",
              "allowed": ["TL", "BR"],
              "home": "BR",
              "autoReturn": true,
              "returnDelayMs": 2500,
              "marginPx": 20,
              "edgeInsetPx": 16,
              "hoverDelayMs": 100,
              "cooldownMs": 300,
              "style": "move",
              "ignoreScreenEdgePx": 0
            },
            "hotkeys": {
              "clickThrough": "Alt+G",
              "dodge": "Alt+Shift+D",
              "mute": "Alt+M",
              "hold": "Ctrl+Alt"
            }
          }
        }
        """;

        Assert(Protocol.TryParseIncoming(validStateJson, out var msg1) && msg1 is StateMessage sm &&
               sm.Settings.ClickThrough && Math.Abs(sm.Settings.Opacity - 1.0) < 1e-9 &&
               sm.Settings.EffectiveMedia == Settings.DefaultMedia &&
               sm.Settings.EffectivePeek == Settings.DefaultPeek &&
               sm.Settings.EffectiveAutoProfiles is { Enabled: true, Rules.Count: 0 } &&
               sm.Settings.Dodge.SafeZones is { Count: 0 } &&
               sm.Settings.Hotkeys is { PlayPause: "Alt+Space", SeekBack: "Alt+Left", SeekForward: "Alt+Right",
                                        Peek: "Alt+P", PrevItem: "Alt+Up", NextItem: "Alt+Down" },
               "Valid legacy STATE parsed with media/peek/hotkey defaults and opacity clamped to 1.0");

        const string mediaAndPeekStateJson = """
        {
          "v": 1,
          "type": "STATE",
          "settings": {
            "clickThrough": false,
            "opacity": 0.7,
            "dodge": {
              "enabled": true,
              "axis": "free",
              "allowed": ["TL", "BR"],
              "home": "BR",
              "style": "move"
            },
            "hotkeys": {
              "clickThrough": "Alt+G",
              "dodge": "Alt+Shift+D",
              "mute": "Alt+M",
              "hold": "Ctrl+Alt",
              "playPause": "Alt+K",
              "seekBack": "Alt+J",
              "seekForward": "Alt+L",
              "prevItem": "Ctrl+Up",
              "nextItem": "Ctrl+Down",
              "peek": "Alt+`"
            },
            "media": {
              "enabled": false,
              "seekSec": 10,
              "wheelVolume": false
            },
            "peek": {
              "enabled": true,
              "key": "Mouse4",
              "idleOpacity": 0.5,
              "activeOpacity": 1.5
            }
          }
        }
        """;

        Assert(Protocol.TryParseIncoming(mediaAndPeekStateJson, out var msgMediaPeek) &&
               msgMediaPeek is StateMessage smMp &&
               smMp.Settings.EffectiveMedia is { Enabled: false, SeekSec: 10, WheelVolume: false } &&
               smMp.Settings.EffectivePeek is { Enabled: true, Key: "Mouse4" } pk &&
               Math.Abs(pk.IdleOpacity - 0.2) < 1e-9 &&
               Math.Abs(pk.ActiveOpacity - 1.0) < 1e-9 &&
               smMp.Settings.Hotkeys is { PlayPause: "Alt+K", SeekBack: "Alt+J", SeekForward: "Alt+L",
                                          Peek: "Alt+`", PrevItem: "Ctrl+Up", NextItem: "Ctrl+Down" },
               "STATE with media, peek (clamped), and extended hotkeys parsed");

        const string invalidPeekKeyJson = """
        {
          "v": 1,
          "type": "STATE",
          "settings": {
            "clickThrough": false,
            "opacity": 0.7,
            "dodge": {
              "enabled": true,
              "axis": "free",
              "allowed": ["TL", "BR"],
              "home": "BR",
              "style": "move"
            },
            "peek": {
              "enabled": true,
              "key": "BogusKey"
            }
          }
        }
        """;

        Assert(!Protocol.TryParseIncoming(invalidPeekKeyJson, out _), "Invalid peek.key enum must be rejected");

        const string invalidDodgeJson = """
        {
          "v": 1,
          "type": "STATE",
          "settings": {
            "clickThrough": false,
            "opacity": 0.7,
            "dodge": {
              "enabled": true,
              "axis": "vertical",
              "allowed": ["TL", "BR"],
              "home": "BR",
              "style": "move"
            }
          }
        }
        """;

        Assert(!Protocol.TryParseIncoming(invalidDodgeJson, out _), "Invalid dodge settings must be rejected");

        const string pipOpenedJson = """
        {"v":1,"type":"PIP_OPENED","tabId":42,"kind":"document","rect":{"x":100,"y":200,"w":480,"h":270},"dpr":1.25}
        """;
        Assert(Protocol.TryParseIncoming(pipOpenedJson, out var msg2) &&
               msg2 is PipOpenedMessage { TabId: 42, Kind: "document", Dpr: 1.25, SavedBounds: null } po &&
               Math.Abs(po.Rect.W - 480) < 1e-9,
               "PIP_OPENED parsed");

        const string popupOpenedWithBoundsJson = """
        {"v":1,"type":"PIP_OPENED","tabId":99,"kind":"popup","rect":{"x":120,"y":140,"w":480,"h":300},"dpr":1.5,"savedBounds":{"x":300,"y":400,"w":520,"h":320}}
        """;
        Assert(Protocol.TryParseIncoming(popupOpenedWithBoundsJson, out var msgPopup) &&
               msgPopup is PipOpenedMessage { TabId: 99, Kind: "popup", Dpr: 1.5, SavedBounds: { X: 300, Y: 400, W: 520, H: 320 } },
               "PIP_OPENED popup with savedBounds parsed");

        const string posOnlyBoundsJson = """
        {"v":1,"type":"PIP_OPENED","tabId":100,"kind":"document","rect":{"x":10,"y":20,"w":400,"h":250},"savedBounds":{"x":640,"y":360,"w":0,"h":0}}
        """;
        Assert(Protocol.TryParseIncoming(posOnlyBoundsJson, out var msgPosOnly) &&
               msgPosOnly is PipOpenedMessage { TabId: 100, SavedBounds: { X: 640, Y: 360, W: 0, H: 0 } },
               "PIP_OPENED position-only savedBounds parsed");

        const string resizeWithTabJson = """
        {"v":1,"type":"PIP_RESIZE","deltaH":-420,"dpr":1.25,"tabId":77}
        """;
        Assert(Protocol.TryParseIncoming(resizeWithTabJson, out var msgResizeTab) &&
               msgResizeTab is PipResizeMessage { DeltaH: -420, Dpr: 1.25, TabId: 77 },
               "PIP_RESIZE with tabId parsed");

        const string resizeLegacyJson = """
        {"v":1,"type":"PIP_RESIZE","deltaH":420,"dpr":1.0}
        """;
        Assert(Protocol.TryParseIncoming(resizeLegacyJson, out var msgResizeLegacy) &&
               msgResizeLegacy is PipResizeMessage { DeltaH: 420, TabId: -1 },
               "PIP_RESIZE without tabId defaults to -1");

        string longText = new('가', 1200);
        string subtitleJson = $$$"""{"v":1,"type":"PIP_SUBTITLE","tabId":15,"text":"{{{longText}}}"}""";
        Assert(Protocol.TryParseIncoming(subtitleJson, out var msgSub) &&
               msgSub is PipSubtitleMessage { TabId: 15 } sub &&
               sub.Text.Length == 1000,
               "PIP_SUBTITLE parsed and clamped to 1000 chars");

        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"PIP_SUBTITLE","tabId":-1}""", out var msgSubEmpty) &&
               msgSubEmpty is PipSubtitleMessage { TabId: -1, Text: "" },
               "PIP_SUBTITLE allows tabId -1 and empty text");

        byte[] boundsBytes = Protocol.SerializeOutgoing(new PipBoundsMessage(99, "popup", 310, 415, 500, 320));
        using var boundsDoc = JsonDocument.Parse(boundsBytes);
        var boundsRoot = boundsDoc.RootElement;
        Assert(boundsRoot.GetProperty("v").GetInt32() == 1 &&
               boundsRoot.GetProperty("type").GetString() == "PIP_BOUNDS" &&
               boundsRoot.GetProperty("tabId").GetInt32() == 99 &&
               boundsRoot.GetProperty("kind").GetString() == "popup" &&
               boundsRoot.GetProperty("x").GetInt32() == 310 &&
               boundsRoot.GetProperty("y").GetInt32() == 415 &&
               boundsRoot.GetProperty("w").GetInt32() == 500 &&
               boundsRoot.GetProperty("h").GetInt32() == 320,
               "PIP_BOUNDS serialized");

        const string localeJson = """
        {"v":1,"type":"LOCALE","strings":{"trayTip":"GhostPiP Engine","trayActive":"GhostPiP Engine (実行中)","trayEmergency":"クリックスルーを解除","trayExit":"終了"}}
        """;
        Assert(Protocol.TryParseIncoming(localeJson, out var msg3) &&
               msg3 is LocaleMessage { Tray: { Exit: "終了", Emergency: "クリックスルーを解除" } },
               "LOCALE parsed");
        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"LOCALE","strings":{}}""", out var msg4) &&
               msg4 is LocaleMessage lm && lm.Tray == TrayStrings.English,
               "LOCALE falls back to English for missing strings");

        byte[] helloBytes = Protocol.SerializeOutgoing(new HelloMessage(Protocol.EngineVersion, ["Alt+G"], Elevated: false));
        using var helloDoc = JsonDocument.Parse(helloBytes);
        Assert(helloDoc.RootElement.GetProperty("type").GetString() == "HELLO" &&
               helloDoc.RootElement.GetProperty("engineVersion").GetString() == "1.2.0" &&
               !helloDoc.RootElement.GetProperty("elevated").GetBoolean() &&
               helloDoc.RootElement.GetProperty("hotkeyErrors")[0].GetString() == "Alt+G",
               "HELLO serialized with elevated=false");

        byte[] helloElevBytes = Protocol.SerializeOutgoing(new HelloMessage(Protocol.EngineVersion, [], Elevated: true));
        using var helloElevDoc = JsonDocument.Parse(helloElevBytes);
        Assert(helloElevDoc.RootElement.GetProperty("elevated").GetBoolean(),
               "HELLO serialized with elevated=true");

        byte[] emergBytes = Protocol.SerializeOutgoing(new IntentMessage("EMERGENCY_RELEASE"));
        using var emergDoc = JsonDocument.Parse(emergBytes);
        Assert(emergDoc.RootElement.GetProperty("type").GetString() == "INTENT" &&
               emergDoc.RootElement.GetProperty("intent").GetString() == "EMERGENCY_RELEASE",
               "EMERGENCY_RELEASE intent serialized");

        byte[] intentBytes = Protocol.SerializeOutgoing(new IntentMessage("SET_HOME", "TL"));
        using var intentDoc = JsonDocument.Parse(intentBytes);
        Assert(intentDoc.RootElement.GetProperty("intent").GetString() == "SET_HOME" &&
               intentDoc.RootElement.GetProperty("corner").GetString() == "TL",
               "INTENT serialized");

        byte[] volIntentBytes = Protocol.SerializeOutgoing(new IntentMessage("MEDIA_VOLUME", Delta: -0.05, TabId: 42));
        using var volIntentDoc = JsonDocument.Parse(volIntentBytes);
        var volRoot = volIntentDoc.RootElement;
        Assert(volRoot.GetProperty("intent").GetString() == "MEDIA_VOLUME" &&
               Math.Abs(volRoot.GetProperty("delta").GetDouble() + 0.05) < 1e-9 &&
               volRoot.GetProperty("tabId").GetInt32() == 42,
               "INTENT MEDIA_VOLUME with delta and tabId serialized");

        byte[] volGlobalBytes = Protocol.SerializeOutgoing(new IntentMessage("MEDIA_VOLUME", Delta: 0.05, TabId: null));
        using var volGlobalDoc = JsonDocument.Parse(volGlobalBytes);
        Assert(volGlobalDoc.RootElement.GetProperty("intent").GetString() == "MEDIA_VOLUME" &&
               Math.Abs(volGlobalDoc.RootElement.GetProperty("delta").GetDouble() - 0.05) < 1e-9 &&
               !volGlobalDoc.RootElement.TryGetProperty("tabId", out _),
               "INTENT MEDIA_VOLUME without tabId omits tabId");

        byte[] peekStateBytes = Protocol.SerializeOutgoing(new PeekStateMessage(true));
        using var peekStateDoc = JsonDocument.Parse(peekStateBytes);
        Assert(peekStateDoc.RootElement.GetProperty("type").GetString() == "PEEK_STATE" &&
               peekStateDoc.RootElement.GetProperty("active").GetBoolean(),
               "PEEK_STATE serialized");

        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"SESSION_STATE","active":true}""", out var msgSessOn) &&
               msgSessOn is SessionStateMessage { Active: true },
               "SESSION_STATE active=true parsed");
        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"SESSION_STATE","active":false}""", out var msgSessOff) &&
               msgSessOff is SessionStateMessage { Active: false },
               "SESSION_STATE active=false parsed");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"SESSION_STATE"}""", out _),
               "SESSION_STATE without active rejected");

        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"PIP_RESIZE","deltaH":99999,"dpr":1.0}""", out var msgResHigh) &&
               msgResHigh is PipResizeMessage { DeltaH: 4000 },
               "PIP_RESIZE deltaH clamps to +4000");
        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"PIP_RESIZE","deltaH":-99999,"dpr":1.0}""", out var msgResLow) &&
               msgResLow is PipResizeMessage { DeltaH: -4000 },
               "PIP_RESIZE deltaH clamps to -4000");
        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"PIP_RESIZE","deltaH":420.6,"dpr":1.5,"tabId":3}""", out var msgResFloat) &&
               msgResFloat is PipResizeMessage { DeltaH: 421, Dpr: 1.5, TabId: 3 },
               "PIP_RESIZE rounds finite float deltaH");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_RESIZE","deltaH":100,"dpr":0.1}""", out _),
               "PIP_RESIZE rejects dpr < 0.25");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_RESIZE","deltaH":100,"dpr":9.0}""", out _),
               "PIP_RESIZE rejects dpr > 8");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_RESIZE","deltaH":100,"tabId":-2}""", out _),
               "PIP_RESIZE rejects tabId < -1");

        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"PIP_OPENED","tabId":0,"kind":"native","rect":{"x":-100000,"y":100000,"w":1,"h":20000},"dpr":0.25}""", out _),
               "PIP_OPENED accepts boundary rect and dpr");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_OPENED","tabId":-1,"kind":"native","rect":{"x":0,"y":0,"w":400,"h":300}}""", out _),
               "PIP_OPENED rejects negative tabId");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_OPENED","tabId":1,"kind":"iframe","rect":{"x":0,"y":0,"w":400,"h":300}}""", out _),
               "PIP_OPENED rejects unknown kind");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_OPENED","tabId":1,"kind":"native","rect":{"x":100001,"y":0,"w":400,"h":300}}""", out _),
               "PIP_OPENED rejects |x| > 100000");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_OPENED","tabId":1,"kind":"native","rect":{"x":0,"y":-100001,"w":400,"h":300}}""", out _),
               "PIP_OPENED rejects |y| > 100000");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_OPENED","tabId":1,"kind":"native","rect":{"x":0,"y":0,"w":0,"h":300}}""", out _),
               "PIP_OPENED rejects w == 0");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_OPENED","tabId":1,"kind":"native","rect":{"x":0,"y":0,"w":400,"h":20001}}""", out _),
               "PIP_OPENED rejects h > 20000");
        Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"PIP_OPENED","tabId":1,"kind":"native","rect":{"x":0,"y":0,"w":400,"h":300},"dpr":8.5}""", out _),
               "PIP_OPENED rejects dpr > 8");

        bool prevTestMode = Protocol.TestMode;
        try
        {
            Protocol.TestMode = false;
            Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"TEST_MOUSE","event":"down","x":10,"y":20}""", out _),
                   "TEST_MOUSE rejected outside GHOSTPIP_TEST_MODE");
            Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"TEST_PEEK","peek":true}""", out _),
                   "TEST_PEEK rejected outside GHOSTPIP_TEST_MODE");
            Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"TEST_HOTKEY","id":"playPause"}""", out _),
                   "TEST_HOTKEY rejected outside GHOSTPIP_TEST_MODE");

            Protocol.TestMode = true;
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_MOUSE","event":"down","x":10,"y":20}""", out var msgMouse) &&
                   msgMouse is TestMouseMessage { Event: "down", X: 10, Y: 20 },
                   "TEST_MOUSE parsed in GHOSTPIP_TEST_MODE");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_PEEK","peek":true}""", out var msgPeekOn) &&
                   msgPeekOn is TestPeekMessage { Peek: true },
                   "TEST_PEEK true parsed in GHOSTPIP_TEST_MODE");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_PEEK","peek":null}""", out var msgPeekNull) &&
                   msgPeekNull is TestPeekMessage { Peek: null },
                   "TEST_PEEK null parsed in GHOSTPIP_TEST_MODE");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_HOTKEY","id":"playPause"}""", out var msgHk) &&
                   msgHk is TestHotkeyMessage { Action: "playPause" },
                   "TEST_HOTKEY playPause parsed in GHOSTPIP_TEST_MODE");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_HOTKEY","id":"peek"}""", out var msgHkPeek) &&
                   msgHkPeek is TestHotkeyMessage { Action: "peek" },
                   "TEST_HOTKEY peek parsed in GHOSTPIP_TEST_MODE");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_HOTKEY","id":"prevItem"}""", out var prev) &&
                   prev is TestHotkeyMessage { Action: "prevItem" }, "TEST_HOTKEY prevItem parsed");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_HOTKEY","id":"nextItem"}""", out var next) &&
                   next is TestHotkeyMessage { Action: "nextItem" }, "TEST_HOTKEY nextItem parsed");
            Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"TEST_HOTKEY","id":"unknown"}""", out _),
                   "TEST_HOTKEY rejects unknown action");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_WHEEL","x":50,"y":60,"delta":120,"altOnly":true}""", out var msgWheelAlt) &&
                   msgWheelAlt is TestWheelMessage { X: 50, Y: 60, Delta: 120, AltOnly: true },
                   "TEST_WHEEL altOnly=true parsed");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_WHEEL","x":50,"y":60,"delta":-120}""", out var msgWheelDef) &&
                   msgWheelDef is TestWheelMessage { X: 50, Y: 60, Delta: -120, Hold: true, AltOnly: false },
                   "TEST_WHEEL altOnly defaults to false");
        }
        finally
        {
            Protocol.TestMode = prevTestMode;
        }
    }

    private static void TestProfileProtocol()
    {
        const string json = """
        {"v":1,"type":"STATE","settings":{
          "dodge":{"allowed":["TL","BR"],"safeZones":[
            {"id":"a","x":0.75,"y":1,"w":0.5,"h":0.1},
            {"id":"b","x":0.3,"y":0.3,"w":0.01,"h":1},
            {"id":"c","x":-1,"y":0,"w":1,"h":1},null,{}]},
          "autoProfiles":{"rules":[
            {"id":"r1","process":"C:\\Games\\DEMO\u0000 App.EXE ","preset":"gaming"},
            {"id":"r2","process":"demo app","preset":"work"},
            {"id":"r1","process":"other","preset":"fps"},
            {"id":"r3","process":"no","preset":"bogus"},
            {"id":"r4","process":"Editor","preset":"hide"},null,{}]}}}
        """;
        Assert(Protocol.TryParseIncoming(json, out var state) && state is StateMessage, "Parse protected settings");
        var parsed = ((StateMessage)state!).Settings;
        Assert(parsed.EffectiveAutoProfiles.Rules is
               [{ Id: "r1", Process: "demo app.exe", Preset: "gaming" }, { Id: "r4", Process: "editor", Preset: "hide" }],
               "Drop invalid and duplicate rules and retain only executable basenames");
        Assert(parsed.Dodge.SafeZones is [{ Id: "a", X: 0.75, Y: 0.98, W: 0.25, H: 0.02 }], "Validate and clip zones");
        string many = json.Replace("null,{}]", string.Join(",", Enumerable.Range(0, 25).Select(i =>
            $$"""{"id":"x{{i}}","process":"x{{i}}","preset":"lecture","x":0,"y":0,"w":1,"h":1}""")) + "]");
        Assert(Protocol.TryParseIncoming(many, out var capped) && capped is StateMessage
               { Settings.EffectiveAutoProfiles.Rules.Count: 20, Settings.Dodge.SafeZones.Count: 8 }, "Profile and zone caps");
        Assert(Protocol.TryParseIncoming("""{"v":1,"type":"REQUEST_LAST_APP"}""", out var request) &&
               request is RequestLastAppMessage, "Parse explicit app request");
        const string inject = """{"v":1,"type":"TEST_FOREGROUND_APP","process":"Game.EXE"}""";
        bool previous = Protocol.TestMode;
        try
        {
            Protocol.TestMode = false;
            Assert(!Protocol.TryParseIncoming(inject, out _), "No simulated foreground outside test mode");
            Protocol.TestMode = true;
            Assert(Protocol.TryParseIncoming(inject, out var test) && test is TestForegroundAppMessage { Process: "game.exe" },
                   "Simulated foreground");
            Assert(Protocol.TryParseIncoming("""{"v":1,"type":"TEST_FOREGROUND_APP","process":null}""", out test) &&
                   test is TestForegroundAppMessage { Process: null }, "Clear simulated foreground");
            Assert(!Protocol.TryParseIncoming("""{"v":1,"type":"TEST_FOREGROUND_APP","process":5}""", out _),
                   "Reject bad foreground input");
        }
        finally { Protocol.TestMode = previous; }

        static string Wire(OutgoingMessage message) => Encoding.UTF8.GetString(Protocol.SerializeOutgoing(message));
        Assert(Wire(new ActiveProfileMessage("r1", "fps")) ==
               """{"v":1,"type":"ACTIVE_PROFILE","ruleId":"r1","preset":"fps","process":null}""", "Profile omits app name");
        Assert(Wire(new ActiveProfileMessage(null, null)) ==
               """{"v":1,"type":"ACTIVE_PROFILE","ruleId":null,"preset":null,"process":null}""", "Clear active rule");
        Assert(Wire(new LastAppMessage("demo.exe")) == """{"v":1,"type":"LAST_APP","process":"demo.exe"}""" &&
               Wire(new LastAppMessage(null)) == """{"v":1,"type":"LAST_APP","process":null}""", "On-demand app reply");
    }

    private static void TestAutoProfiles()
    {
        var config = new AutoProfilesConfig(true, [new("r1", "game", "gaming"), new("r2", "Editor.exe", "work")]);
        Assert(AutoProfiles.Match(config, "GAME.EXE")?.Id == "r1" && AutoProfiles.Match(config, "editor")?.Id == "r2",
               "Executable suffix and casing are optional");
        Assert(AutoProfiles.Match(config, null) is null && AutoProfiles.Match(config, "other.exe") is null &&
               AutoProfiles.Match(config with { Enabled = false }, "game") is null, "No match or disabled");
        Assert(PipTracker.IsBrowser("CHROME.EXE") && PipTracker.IsBrowser("brave.exe") &&
               PipTracker.IsBrowser("msedge.exe") && PipTracker.IsBrowser("whale.exe") &&
               !PipTracker.IsBrowser("chrome-helper.exe"), "Exclude browser processes");
        var saved = Settings.Defaults with
        {
            AutoProfiles = config, ShowChat = false, Opacity = 0.4,
            Peek = new PeekConfig(true, "Mouse4", 0.15, 1),
            Dodge = Settings.Defaults.Dodge with { SafeZones = [new("z", 0, 0, 0.5, 0.5)] }
        };
        Settings Apply(string preset) => AutoProfiles.ComputeEffectiveSettings(saved, new("r", "app", preset));
        Assert(Apply("gaming") is { ClickThrough: true, Opacity: 0.55, Dodge.Enabled: true, Dodge.Style: "move",
                                    EffectivePeek.Enabled: false, ShowChat: false }, "Gaming preset");
        Assert(Apply("fps") is { ClickThrough: true, Opacity: 0.7, Dodge.Enabled: false,
            EffectivePeek: { Enabled: true, Key: "Mouse4", IdleOpacity: 0, ActiveOpacity: 0.8 } }, "FPS preset");
        Assert(Apply("work") is { ClickThrough: false, Opacity: 0.75, Dodge.Enabled: true, Dodge.Style: "fade",
                                  EffectivePeek.Enabled: false }, "Work preset");
        Assert(Apply("stream") is { ClickThrough: false, Opacity: 0.9, Dodge.Enabled: true, Dodge.Style: "move",
                                    EffectivePeek.Enabled: false, ShowChat: true }, "Stream preset");
        Assert(Apply("lecture") is { ClickThrough: false, Opacity: 1, Dodge.Enabled: false, EffectivePeek.Enabled: false,
                                     ShowChat: false }, "Lecture preset");
        var hidden = Apply("hide");
        Assert(hidden is { ClickThrough: true, Opacity: 0, AllowZeroAlpha: true, Dodge.Enabled: false, EffectivePeek.Enabled: false }
               && GhostStyle.ComputeAlpha(hidden.Opacity, hidden.AllowZeroAlpha) == 0, "Hide must be fully transparent");
        Assert(hidden.Dodge.SafeZones == saved.Dodge.SafeZones && hidden.Hotkeys == saved.Hotkeys &&
               ReferenceEquals(saved, AutoProfiles.ComputeEffectiveSettings(saved, null)) &&
               saved is { Opacity: 0.4, EffectivePeek.Enabled: true, Dodge.Enabled: true }, "Original settings survive overlays");
    }

    private static void TestProtectedDodge()
    {
        var cfg = Settings.Defaults.Dodge with { EdgeInsetPx = 10, MarginPx = 0, HoverDelayMs = 0, AutoReturn = false };
        var area = new DodgeRect(0, 0, 1000, 600);
        var tl = new DodgeRect(0, 0, 220, 120);
        var tr = new DodgeRect(780, 0, 1000, 120);
        var bl = new DodgeRect(0, 480, 220, 600);
        var br = new DodgeRect(780, 480, 1000, 600);
        var input = new DodgeInput(1000, new(900, 540), new(200, 100), area);
        var start = DodgeSolver.InitialState("BR");
        DodgeStepResult Step(DodgeInput i, DodgeConfig? c = null, DodgeState? s = null) =>
            DodgeSolver.Step(s ?? start, i, c ?? cfg);
        Assert(Step(input with { SafeZones = [tl] }).Action == new DodgeAction("move", "BL") &&
               Step(input with { Obstacles = [tl] }).Action == new DodgeAction("move", "BL") &&
               Step(input with { SafeZones = [tl], Obstacles = [bl] }).Action == new DodgeAction("move", "TR"),
               "Keep clear of HUD and neighboring PiPs before considering slots");
        var allCorners = input with { SafeZones = [tl, tr, bl, br] };
        Assert(Step(allCorners).Action == new DodgeAction("move", "TL", TargetRect: new(10, 120, 210, 220)),
               "Farthest clear offset");
        var slide = Step(allCorners, cfg with { Axis = "horizontal", Allowed = ["BL", "BR"] });
        Assert(slide.Action == new DodgeAction("move", "BL", TargetRect: new(220, 490, 420, 590)), "Axis-restricted offset");
        var returning = cfg with { AutoReturn = true, ReturnDelayMs = 0 };
        var far = input with { Now = 1500, Cursor = new(650, 390) };
        Assert(Step(far with { Rect = slide.Action.TargetRect }, returning with { Home = "BL" }, slide.State).Action.Corner == "BL",
               "Return from an offset at home after the blockers disappear");
        Assert(Step(input with { SafeZones = [area] }).Action == new DodgeAction("fade", On: true) &&
               Step(input with { Cursor = null, SafeZones = [area] }).Action.Type == "stay", "No clear position");
        var escape = far with { SafeZones = [br] };
        Assert(Step(escape).Action.Corner == "TL" && Step(escape with { Cursor = null }).Action.Corner == "TL" &&
               Step(escape with { AvoidOnly = true }).Action.Corner == "TL", "Evacuate without hover");
        Assert(Step(escape with { CustomPos = true }).Action.Type == "stay" &&
               Step(escape, cfg with { Style = "fade" }).Action.Type == "stay" &&
               Step(escape, cfg with { Enabled = false }).Action.Type == "stay" &&
               Step(escape, cfg, start with { LastMoveAt = 1400 }).Action.Type == "stay", "Respect manual positions and cooldown");
        var away = DodgeSolver.InitialState("TL") with { OutsideHomeSince = 0 };
        Assert(Step(escape, returning, away) is { State.OutsideHomeSince: null, Action.Type: "stay" } &&
               Step(far with { Obstacles = [br] }, returning, away).Action.Type == "stay" &&
               Step(far, returning, away).Action.Corner == "BR", "Hold off on blocked return");
        Assert(new SafeZone("m", 0.25, 0.5, 0.5, 0.5).ToPixels(new(-1000, 20, 0, 620)) == new DodgeRect(-750, 320, -250, 620),
               "Zones use physical monitor area including negative offsets");
    }

    private static void TestHotkeys()
    {
        string hkVectorsPath = ResolveSharedPath("hotkey-vectors.json");
        using var doc = JsonDocument.Parse(File.ReadAllBytes(hkVectorsPath));
        var reservedJson = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in doc.RootElement.GetProperty("reserved").EnumerateArray())
        {
            string combo = item.GetString()!;
            reservedJson.Add(combo);
            Assert(!Hotkeys.TryParseHotkey(combo, out _, out _), $"Reserved hotkey '{combo}' must be rejected");
        }
        Assert(reservedJson.SetEquals(Hotkeys.Reserved), "Hotkeys.Reserved must match shared/hotkey-vectors.json");

        foreach (var c in doc.RootElement.GetProperty("cases").EnumerateArray())
        {
            string spec = c.GetProperty("spec").GetString()!;
            bool expected = c.GetProperty("valid").GetBoolean();
            bool actual = Hotkeys.TryParseHotkey(spec, out _, out _, out _);
            Assert(actual == expected, $"Hotkey vector '{spec}': expected valid={expected}, got {actual}");
        }

        Assert(Hotkeys.TryParseHotkey("Alt+G", out uint m1, out uint vk1) &&
               m1 == Hotkeys.MOD_ALT && vk1 == 'G', "Alt+G parsed");

        Assert(Hotkeys.TryParseHotkey("Alt+Shift+D", out uint m2, out uint vk2) &&
               m2 == (Hotkeys.MOD_ALT | Hotkeys.MOD_SHIFT) && vk2 == 'D', "Alt+Shift+D parsed");

        Assert(Hotkeys.TryParseHotkey("Alt+M", out uint m3, out uint vk3) &&
               m3 == Hotkeys.MOD_ALT && vk3 == 'M', "Alt+M parsed");

        Assert(Hotkeys.TryParseHotkey("Ctrl+Shift+F1", out uint m4, out uint vk4) &&
               m4 == (Hotkeys.MOD_CONTROL | Hotkeys.MOD_SHIFT) && vk4 == 0x70, "Ctrl+Shift+F1 parsed");

        Assert(Hotkeys.TryParseHotkey("F8", out uint m5, out uint vk5) &&
               m5 == 0 && vk5 == 0x77, "Standalone F8 parsed");

        Assert(Hotkeys.TryParseHotkey("Alt+`", out uint m6, out uint vk6) &&
               m6 == Hotkeys.MOD_ALT && vk6 == 0xC0, "Alt+` parsed");

        Assert(Hotkeys.TryParseHotkey("Alt+Space", out uint m7, out uint vk7) &&
               m7 == Hotkeys.MOD_ALT && vk7 == 0x20, "Alt+Space parsed");

        Assert(Hotkeys.TryParseHotkey("Alt+Left", out uint m8, out uint vk8) &&
               m8 == Hotkeys.MOD_ALT && vk8 == 0x25, "Alt+Left parsed");

        Assert(Hotkeys.TryParseHotkey("Alt+Right", out uint m9, out uint vk9) &&
               m9 == Hotkeys.MOD_ALT && vk9 == 0x27, "Alt+Right parsed");

        Assert(Hotkeys.TryParseHotkey("Alt+P", out uint m10, out uint vk10) &&
               m10 == Hotkeys.MOD_ALT && vk10 == 'P', "Alt+P parsed");

        Assert(Hotkeys.TryParseHotkey("Alt+Up", out uint upMods, out uint up) &&
               upMods == Hotkeys.MOD_ALT && up == 0x26, "Alt+Up parsed");
        Assert(Hotkeys.TryParseHotkey("Alt+Down", out uint downMods, out uint down) &&
               downMods == Hotkeys.MOD_ALT && down == 0x28, "Alt+Down parsed");

        // Use a message-only window for the Peek toggle and the two navigation keys.
        const int HWND_MESSAGE = -3;
        nint hwnd = Program.CreateWindowExW(0, "STATIC", "", 0, 0, 0, 0, 0, HWND_MESSAGE, 0, 0, 0);
        Assert(hwnd != 0, "Hotkey self-test window created");
        try
        {
            using var hotkeys = new Hotkeys(hwnd);
            // A running engine owns Alt+P even at idle. Exercise the same registration with
            // a test-only chord so packaging can run this test alongside the installed host.
            var config = new HotkeyConfig("", "", "", "Ctrl+Alt", PlayPause: "", SeekBack: "", SeekForward: "",
                                          Peek: "Ctrl+Alt+Shift+P");
            Assert(!Settings.Defaults.EffectivePeek.Enabled && Settings.Defaults.Hotkeys.Peek == "Alt+P",
                   "The default Peek mode is off with Alt+P configured");
            var errors = hotkeys.Apply(config, media: false);
            Assert(hotkeys.IsRegistered(Hotkeys.ID_PEEK),
                   $"Peek toggle must register with Peek and media off: {string.Join(", ", errors)}");
            errors = hotkeys.Apply(config, media: true);
            Assert(hotkeys.IsRegistered(Hotkeys.ID_PREV_ITEM) && hotkeys.IsRegistered(Hotkeys.ID_NEXT_ITEM),
                   $"Navigation hotkey registration failed: {string.Join(", ", errors)}");
            hotkeys.Apply(config, media: false);
            Assert(hotkeys.IsRegistered(Hotkeys.ID_PEEK), "Disabling media must leave the Peek toggle registered");
            Assert(!hotkeys.IsRegistered(Hotkeys.ID_PREV_ITEM) && !hotkeys.IsRegistered(Hotkeys.ID_NEXT_ITEM),
                   "Navigation hotkeys released when media is disabled");
        }
        finally
        {
            Program.DestroyWindow(hwnd);
        }
    }

    private static void TestNativeMessaging()
    {
        using var ms = new MemoryStream();
        string incomingJson = """{"v":1,"type":"PIP_CLOSED","tabId":7}""";
        NativeMessagingHost.WriteFrame(ms, Encoding.UTF8.GetBytes(incomingJson));
        NativeMessagingHost.WriteMessage(ms, new PipBoundMessage(7));

        ms.Position = 0;
        Assert(NativeMessagingHost.ReadFrame(ms, out byte[]? f1) == FrameStatus.Frame &&
               f1 is not null && Protocol.TryParseIncoming(f1, out var m1) && m1 is PipClosedMessage { TabId: 7 },
               "Frame 1 round-trip");

        Assert(NativeMessagingHost.ReadFrame(ms, out byte[]? f2) == FrameStatus.Frame &&
               f2 is not null && Encoding.UTF8.GetString(f2).Contains("\"PIP_BOUND\""),
               "Frame 2 round-trip");

        Assert(NativeMessagingHost.ReadFrame(ms, out byte[]? eofPayload) == FrameStatus.End && eofPayload is null,
               "EOF returns FrameStatus.End");

        using var overStream = new MemoryStream();
        uint overLen = NativeMessagingHost.MaxFrameBytes + 128;
        Span<byte> lenHdr = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(lenHdr, overLen);
        overStream.Write(lenHdr);
        overStream.Write(new byte[overLen]);
        NativeMessagingHost.WriteFrame(overStream, Encoding.UTF8.GetBytes(incomingJson));
        overStream.Position = 0;

        Assert(NativeMessagingHost.ReadFrame(overStream, out byte[]? skippedPayload) == FrameStatus.Oversize &&
               skippedPayload is null,
               "Oversize frame drained and returns FrameStatus.Oversize");
        Assert(NativeMessagingHost.ReadFrame(overStream, out byte[]? recoveredPayload) == FrameStatus.Frame &&
               recoveredPayload is not null &&
               Protocol.TryParseIncoming(recoveredPayload, out var recoveredMsg) &&
               recoveredMsg is PipClosedMessage { TabId: 7 },
               "Valid frame after oversize frame is read intact");

        var q = new OutgoingQueue();
        q.Enqueue(new PipHoverMessage(5, true));
        q.Enqueue(new PipHoverMessage(5, false));
        Assert(q.Count == 1, "OutgoingQueue coalesces PIP_HOVER per tabId");
        Assert(q.TryTake(0, out byte[]? coalescedBytes) && coalescedBytes is not null &&
               Encoding.UTF8.GetString(coalescedBytes).Contains("\"hovered\":false"),
               "Coalesced PIP_HOVER keeps latest value");

        for (int i = 0; i < OutgoingQueue.Capacity + 10; i++)
            q.Enqueue(new PipHoverMessage(1000 + i, true));
        Assert(q.Count == OutgoingQueue.Capacity, "Coalesced state messages cap at OutgoingQueue.Capacity");
        q.Enqueue(new IntentMessage("EMERGENCY_RELEASE"));
        Assert(q.Count == OutgoingQueue.Capacity + 1, "Intent messages are never dropped when queue is full");
    }

    private static void TestGhostStyleAlpha()
    {
        Assert(GhostStyle.ComputeAlpha(0.0) == 26, "Legacy opacity 0.0 -> alpha 26 floor");
        Assert(GhostStyle.ComputeAlpha(0.1) == 26, "Opacity 0.1 -> alpha 26");
        Assert(GhostStyle.ComputeAlpha(0.5) == 128, "Opacity 0.5 -> alpha 128");
        Assert(GhostStyle.ComputeAlpha(1.0) == 255, "Opacity 1.0 -> alpha 255");
        Assert(GhostStyle.ComputeAlpha(0.0, allowZero: true) == 0, "Peek opacity 0.0 -> alpha 0");
        Assert(GhostStyle.ComputeAlpha(0.05, allowZero: true) == 13, "Peek opacity 0.05 -> alpha 13");
        Assert(GhostStyle.ComputeAlpha(0.8, allowZero: true) == 204, "Peek opacity 0.8 -> alpha 204");
    }

    private static void TestMultiWindowHelpers()
    {
        var candidates = new List<(nint Hwnd, DodgeRect Rect)>
        {
            ((nint)1001, new DodgeRect(0, 0, 960, 720)),
            ((nint)1002, new DodgeRect(192, 198, 192 + 496, 198 + 278))
        };

        nint popupMatch = PipTracker.FindBestMatch(candidates, "popup", new PipRect(200, 200, 480, 270), 1.0);
        Assert(popupMatch == (nint)1002, "Popup matching picks DWM-framed popup window");

        var onlyMainBrowser = new List<(nint Hwnd, DodgeRect Rect)>
        {
            ((nint)1001, new DodgeRect(0, 0, 960, 720))
        };
        Assert(PipTracker.FindBestMatch(onlyMainBrowser, "popup", new PipRect(200, 200, 480, 270), 1.0) == IntPtr.Zero,
               "Popup matching never hijacks normal browser window via loose fallback");
        Assert(PipTracker.FindBestMatch(onlyMainBrowser, "document", new PipRect(200, 200, 480, 270), 1.0) == IntPtr.Zero,
               "Document matching never hijacks unrelated topmost window via loose fallback");

        var winCandidates = new List<WindowCandidate>
        {
            new((nint)2001, new DodgeRect(200, 200, 680, 470), Topmost: true),
            new((nint)2002, new DodgeRect(200, 200, 680, 470), Topmost: false)
        };
        Assert(PipTracker.MatchPending([], winCandidates).Count == 0,
               "No window binds when there is no pending open request");

        var docPending = new PendingOpen(10, "document", new PipRect(200, 200, 480, 270), 1.0, null, 100);
        var onlyNonTopmost = new List<WindowCandidate> { winCandidates[1] };
        Assert(PipTracker.MatchPending([docPending], onlyNonTopmost).Count == 0,
               "Document PiP never binds a non-topmost candidate");

        var popupPending = new PendingOpen(11, "popup", new PipRect(200, 200, 480, 270), 1.0, null, 110);
        var matchedBoth = PipTracker.MatchPending([docPending, popupPending], winCandidates);
        Assert(matchedBoth.Count == 2 &&
               matchedBoth[0] == (10, (nint)2001) &&
               matchedBoth[1] == (11, (nint)2002),
               "MatchPending pairs topmost to document and remaining candidate to popup without double-binding");

        var cfg = Settings.Defaults.Dodge;
        Assert(Program.ChooseUnoccupiedCorner(cfg, []) == "BR", "First window chooses Home");
        Assert(Program.ChooseUnoccupiedCorner(cfg, ["BR"]) == "TL", "Second window chooses first unoccupied Allowed corner");
        Assert(Program.ChooseUnoccupiedCorner(cfg, ["BR", "TL"]) == "TR", "Third window chooses TR");
        Assert(Program.ChooseUnoccupiedCorner(cfg, ["BR", "TL", "TR"]) == "BL", "Fourth window chooses BL");
    }

    private static void TestPendingOpenTimeout()
    {
        // Dimensions below the candidate minimum cannot match any real desktop window.
        const string json = """{"v":1,"type":"PIP_RECT_UPDATED","tabId":7,"rect":{"x":9,"y":8,"w":2,"h":3},"dpr":1.25}""";
        Assert(Protocol.TryParseIncoming(json, out var parsed) &&
               parsed is PipRectUpdatedMessage { TabId: 7, Rect.W: 2, Dpr: 1.25 }, "Parse pending rect update");
        var update = (PipRectUpdatedMessage)parsed!;
        var sent = new List<OutgoingMessage>();
        long now = 100;
        using var tracker = new PipTracker(0, new GhostStyle(), sent.Add, () => now);
        var open = new PipOpenedMessage(7, "document", new PipRect(0, 0, 1, 1), 1);
        tracker.OnPipOpened(open, now);
        tracker.OnPipOpened(open with { Rect = update.Rect, Dpr = update.Dpr }, now = 1300);
        tracker.OnPipOpened(open, now = 2500);
        tracker.OnPipRectUpdated(update);
        tracker.Tick(now = 3099);
        Assert(tracker.HasPending && sent.Count == 0, "Pending until the original three-second deadline");
        tracker.Tick(now = 3100);
        tracker.OnPipRectUpdated(update);
        tracker.Tick(now = 7000);
        Assert(!tracker.HasPending && sent is [PipLostMessage { TabId: 7, Reason: "not_found" }],
               "Repeated opens retain StartedAtMs and late geometry cannot revive an expired search");
        sent.Clear();
        tracker.OnPipOpened(open, now);
        tracker.OnPipOpened(open with { TabId = 8 }, now);
        tracker.Tick(now += 3000);
        Assert(!tracker.HasPending && sent.Count == 2, "All expired opens are removed together");
    }

    private static void TestPointerSession()
    {
        var target = new HitTarget((nint)3001, new DodgeRect(100, 100, 500, 350), Hosted: true, Native: false, TabId: 12, Scale: 1.0);
        var snapshot = new HookSnapshot([target], Enabled: true, PassThrough: false, VolumeWheel: true);
        var ps = new PointerSession();

        Assert(!ps.OnButtonDown(snapshot, 200, 200, hold: false, out var obs1) && obs1 == target && ps.Phase == PointerPhase.Idle,
               "Interior click without hold is observed but not swallowed");

        Assert(ps.OnButtonDown(snapshot, 200, 200, hold: true, out _) && ps.Phase == PointerPhase.Down,
               "Hold + interior click enters Down phase and swallows button-down");
        Assert(ps.OnMove(202, 201).Kind == PointerActionKind.None && ps.Phase == PointerPhase.Down,
               "Sub-threshold move stays in Down phase");
        var clickEnd = ps.OnButtonUp(202, 201);
        Assert(clickEnd is { Kind: PointerEndKind.Click, Hwnd: 3001 } && ps.Phase == PointerPhase.Idle,
               "Button-up from Down emits Click and resets to Idle");

        Assert(ps.OnButtonDown(snapshot, 200, 200, hold: true, out _) && ps.Phase == PointerPhase.Down,
               "Start drag gesture");
        var moveAct = ps.OnMove(220, 230);
        Assert(moveAct is { Kind: PointerActionKind.Move, Hwnd: 3001, L: 120, T: 130, W: 400, H: 250 } &&
               ps.Phase == PointerPhase.Dragging,
               "Move past threshold enters Dragging and computes moved rect");
        var dragEnd = ps.OnButtonUp(220, 230);
        Assert(dragEnd is { Kind: PointerEndKind.Drag, Hwnd: 3001 } && ps.Phase == PointerPhase.Idle,
               "Button-up from Dragging emits Drag and resets to Idle");

        Assert(ps.OnButtonDown(snapshot, 496, 346, hold: false, out _) && ps.Phase == PointerPhase.Resizing,
               "Corner button-down enters Resizing phase");
        var resizeAct = ps.OnMove(50, 50);
        Assert(resizeAct is { Kind: PointerActionKind.Resize, Hwnd: 3001, L: 100, T: 100, W: PointerSession.MinResizeW, H: PointerSession.MinResizeH },
               "Resize clamps to minimum dimensions");
        var resizeEnd = ps.OnButtonUp(50, 50);
        Assert(resizeEnd is { Kind: PointerEndKind.Resize, Hwnd: 3001, Resized: true } && ps.Phase == PointerPhase.Idle,
               "Button-up from Resizing emits Resize with Resized=true");

        Assert(snapshot.DecideWheel(10, 10, hold: false, altOnly: true) == (WheelAction.Volume, true),
               "Alt+Wheel triggers global volume wheel");
        Assert(snapshot.DecideWheel(200, 200, hold: true, altOnly: false) == (WheelAction.Opacity, true),
               "Hold+Wheel over PiP triggers opacity wheel");
    }

    private static void TestDpi()
    {
        Assert(Math.Abs(Dpi.ScaleOf(0) - 1.0) < 1e-9, "ScaleOf(0) defaults to 1.0");
        Assert(Math.Abs(Dpi.ScaleOf(96) - 1.0) < 1e-9, "ScaleOf(96) == 1.0");
        Assert(Math.Abs(Dpi.ScaleOf(144) - 1.5) < 1e-9, "ScaleOf(144) == 1.5");
        Assert(Dpi.Px(16, 1.5) == 24, "Dpi.Px scales and rounds");
        Assert(Dpi.HasSize(new PipRect(10, 20, 300, 200)), "HasSize true for positive w/h");
        Assert(!Dpi.HasSize(new PipRect(10, 20, 0, 0)), "HasSize false for zero w/h");

        var scaledCfg = Dpi.ScaleDodge(Settings.Defaults.Dodge, 1.5);
        Assert(scaledCfg.MarginPx == 30 && scaledCfg.EdgeInsetPx == 24, "ScaleDodge scales MarginPx and EdgeInsetPx");

        var area = new DodgeRect(1920, 0, 3840, 1080);
        var clamped = Dpi.ClampSavedBounds(new PipRect(5000, -200, 100, 80), area, 1.5, 480, 270);
        Assert(clamped.W == 270 && clamped.H == 180 && clamped.R == 3840 && clamped.T == 0,
               "ClampSavedBounds enforces DPI-scaled min size and clamps into monitor work area");

        var posOnly = Dpi.ClampSavedBounds(new PipRect(2000, 100, 0, 0), area, 1.0, 480, 270);
        Assert(posOnly == new DodgeRect(2000, 100, 2480, 370),
               "ClampSavedBounds preserves current size for position-only bounds");
    }

    private static void TestSubtitleOverlayRasterizer()
    {
        SubtitleOverlay.RenderTestBitmap(
            "자막 테스트\nSubtitle Test",
            360,
            18,
            out int w,
            out int h,
            out int nonZeroAlphaPixels,
            out bool validPremultiplied);

        Assert(w > 0 && h > 0, $"Subtitle bitmap dimensions must be positive, got {w}x{h}");
        Assert(nonZeroAlphaPixels > 50, $"Subtitle bitmap must contain rendered pixels, got {nonZeroAlphaPixels}");
        Assert(validPremultiplied, "Subtitle bitmap must contain valid premultiplied BGRA pixels with rendered glyphs");
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition)
            throw new InvalidOperationException(message);
    }
}
