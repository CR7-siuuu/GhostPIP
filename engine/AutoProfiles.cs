namespace GhostPiP.Engine;

/// <summary>Pure matching and overrides. Only the base settings may be edited by user actions.</summary>
public static class AutoProfiles
{
    public static string? NormalizeProcess(string? raw)
    {
        if (string.IsNullOrEmpty(raw)) return null;
        var name = Path.GetFileName(raw);
        if (name.Any(char.IsControl))
            name = new string(name.Where(c => !char.IsControl(c)).ToArray());
        name = name.Trim().ToLowerInvariant();
        return name.Length is 0 or > 120 || name.IndexOfAny([':', '*', '?', '"', '<', '>', '|']) >= 0 ||
               ProcessKey(name).Length == 0 ? null : name;
    }

    public static string ProcessKey(string name) =>
        name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? name[..^4] : name;

    public static bool IsPreset(string preset) => preset is "gaming" or "fps" or "work" or "stream" or "lecture" or "hide";

    public static AutoProfileRule? Match(AutoProfilesConfig config, string? process)
    {
        if (!config.Enabled || string.IsNullOrEmpty(process)) return null;
        string key = ProcessKey(process);
        foreach (var rule in config.Rules)
            if (string.Equals(ProcessKey(rule.Process), key, StringComparison.OrdinalIgnoreCase))
                return rule;
        return null;
    }

    // Mirror GhostPiPSettings.PRESETS, retaining the user's axis, zones, hotkeys and Peek key.
    public static Settings ComputeEffectiveSettings(Settings settings, AutoProfileRule? rule)
    {
        if (rule is null || !settings.Enabled || !settings.EffectiveAutoProfiles.Enabled) return settings;
        Settings Apply(bool through, double opacity, string? style = null, bool? chat = null, bool fps = false) =>
            settings with
            {
                ClickThrough = through,
                Opacity = opacity,
                ShowChat = chat ?? settings.ShowChat,
                Dodge = settings.Dodge with { Enabled = style != null, Style = style ?? settings.Dodge.Style },
                Peek = fps ? settings.EffectivePeek with { Enabled = true, IdleOpacity = 0, ActiveOpacity = 0.8 }
                           : settings.EffectivePeek with { Enabled = false }
            };
        return rule.Preset switch
        {
            "gaming" => Apply(true, 0.55, "move"),
            "fps" => Apply(true, 0.7, fps: true),
            "work" => Apply(false, 0.75, "fade"),
            "stream" => Apply(false, 0.9, "move", chat: true),
            "lecture" => Apply(false, 1, chat: false),
            "hide" => Apply(true, 0),
            _ => settings
        };
    }
}
