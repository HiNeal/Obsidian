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

    // ---------- 单词表（最多三列，仅改显示，源码不动） ----------
    new Setting(containerEl).setName("单词表").setHeading();
    const dropdown = (name, desc, key, options) => new Setting(containerEl)
      .setName(name)
      .setDesc(desc)
      .addDropdown((d) => {
        for (const [value, label] of options) d.addOption(value, label);
        d.setValue(settings[key]).onChange(async (value) => {
          settings[key] = value;
          await save();
        });
      });
    dropdown("第一列", "展示单词, 或展示本行语块 (语块中的靶心词紫色高亮)", "vocabColumn1",
      [["word", "单词"], ["chunk", "语块"]]);
    dropdown("第二列", "展示中文释义, 或展示英文释义 (英意), 或展示记忆", "vocabColumn2",
      [["zh", "中文释义"], ["en", "英文释义"], ["memory", "记忆"]]);
    dropdown("第三列", "不显示, 或显示中文释义, 或显示记忆, 或显示同义词", "vocabColumn3",
      [["none", "无"], ["zh", "中文释义"], ["memory", "记忆"], ["synonym", "同义词"]]);
    new Setting(containerEl)
      .setName("按评分排序")
      .setDesc("将含「评分」列的表格按 5 → 0 降序显示，同分保持原顺序（仅改显示，不改源码）")
      .addToggle((toggle) => toggle.setValue(settings.sortTablesByScore).onChange(async (value) => {
        settings.sortTablesByScore = value;
        await save();
      }));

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
