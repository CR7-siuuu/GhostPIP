namespace GhostPiP.Engine;

public static unsafe partial class Program
{
    private static nint _lastFgHwnd;
    private static string? _foregroundApp;
    private static string? _lastNonBrowserApp;
    private static TestForegroundAppMessage? _testForeground;
    private static AutoProfileRule? _activeProfile;
    private static AutoProfilesConfig? _matchedConfig;
    private static bool _suspendProfile;
    private static Settings? _profileBase;
    private static Settings _profileSettings = Settings.Defaults;
    private static bool ProfileHidden => _activeProfile?.Preset == "hide";

    // Base settings are immutable records. Rebuild only on a new base or a rule transition.
    private static Settings EffectiveSettings
    {
        get
        {
            if (_activeProfile is null) return _settings;
            if (!ReferenceEquals(_profileBase, _settings))
            {
                _profileBase = _settings;
                _profileSettings = AutoProfiles.ComputeEffectiveSettings(_settings, _activeProfile);
            }
            return _profileSettings;
        }
    }

    private static void RefreshForegroundProfile()
    {
        var previousApp = _foregroundApp;
        if (_testForeground is not null)
        {
            _foregroundApp = _testForeground.Process;
        }
        else if (_pipTracker is not { Tracked.Count: > 0 })
        {
            _lastFgHwnd = 0;
            _foregroundApp = null;
            _suspendProfile = false;
        }
        else
        {
            nint hwnd = GetForegroundWindow();
            if (hwnd != _lastFgHwnd)
            {
                _lastFgHwnd = hwnd;
                if (_pipTracker.TryGetExternalApp(hwnd, out var app))
                {
                    if (app != _foregroundApp) _suspendProfile = false;
                    _foregroundApp = app;
                }
            }
        }

        var config = _settings.EffectiveAutoProfiles;
        if (previousApp == _foregroundApp && ReferenceEquals(config, _matchedConfig) &&
            !(_suspendProfile && _activeProfile is not null)) return;
        _matchedConfig = config;
        if (_foregroundApp is not null && !PipTracker.IsBrowser(_foregroundApp))
            _lastNonBrowserApp = _foregroundApp;
        var next = _suspendProfile ? null : AutoProfiles.Match(config, _foregroundApp);
        if (next == _activeProfile) return;
        bool wasHidden = ProfileHidden;
        _activeProfile = next;
        _profileBase = null;
        ClearTrackedFade();
        if (wasHidden || ProfileHidden) ResetPointerState();
        // Only a configured rule identifier and preset leave the engine during normal operation.
        _nativeHost?.Send(new ActiveProfileMessage(next?.Id, next?.Preset));
    }

    private static string? RequestLastApp()
    {
        string? app = _testForeground is null
            ? _pipTracker?.TopNonBrowserApp(GetForegroundWindow())
            : _testForeground.Process;
        if (app is not null && !PipTracker.IsBrowser(app)) _lastNonBrowserApp = app;
        return _lastNonBrowserApp;
    }
}
