const { Platform, PluginSettingTab, Setting, Notice } = require("obsidian");
const { DEFAULT_SETTINGS } = require("./settings");

class TableSoundSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    const settings = this.plugin.settings;
    const save = async () => this.plugin.saveSettings();
    containerEl.empty();

    // ---------- 表格（仅桌面端） ----------
    if (!Platform.isMobile) {
      new Setting(containerEl).setName("表格").setHeading();

      new Setting(containerEl)
        .setName("展示记忆列")
        .setDesc("开启后在词汇表第三列展示「记忆」列")
        .addToggle((toggle) => toggle.setValue(settings.showMemoryColumn).onChange(async (value) => {
          settings.showMemoryColumn = value;
          await save();
        }));
    }

    // ---------- 音频 ----------
    // ---------- 听力 ----------
    new Setting(containerEl).setName("听力").setHeading();




    new Setting(containerEl)
      .setName("悬停朗读")
      .addToggle((toggle) => toggle.setValue(settings.listeningHoverAudio).onChange(async (value) => {
        settings.listeningHoverAudio = value;
        await save();
      }));


    // ---------- 阅读 ----------
    new Setting(containerEl).setName("阅读").setHeading();




    new Setting(containerEl)
      .setName("悬停朗读")
      .addToggle((toggle) => toggle.setValue(settings.readingHoverAudio).onChange(async (value) => {
        settings.readingHoverAudio = value;
        await save();
      }));


    for (const [label, kind] of [["写作", "Writing"], ["口语", "Speaking"]]) {
      new Setting(containerEl).setName(label).setHeading();
      const audioKey = `${kind.toLowerCase()}HoverAudio`;
      new Setting(containerEl)
        .setName("悬停朗读")
        .addToggle(toggle => toggle.setValue(settings[audioKey]).onChange(async value => {
          settings[audioKey] = value;
          await save();
        }));
    }

    new Setting(containerEl).setName("音频").setHeading();

    new Setting(containerEl)
      .setName("播放速度")
      .addSlider((slider) =>
        slider
          .setLimits(0.5, 1.5, 0.05)
          .setValue(settings.playbackRate)
          .setDynamicTooltip()
          .onChange(async (value) => {
            settings.playbackRate = value;
            await save();
          })
      );

    // ---------- 恢复默认 ----------
    new Setting(containerEl)
      .setName("恢复默认设置")
      .addButton((button) =>
        button
          .setButtonText("恢复默认")
          .setWarning()
          .onClick(async () => {
            this.plugin.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
            await save();
            this.display();
            new Notice("已恢复默认设置", 2000);
          })
      );
  }
}

module.exports = { TableSoundSettingTab };
