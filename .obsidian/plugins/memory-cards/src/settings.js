const { PluginSettingTab, Setting } = require("obsidian");
const { AUTO_CARD_CATEGORIES, TOP_LINE_MODES } = require("./constants");

class MemoryCardsSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    this.containerEl.empty();
    new Setting(this.containerEl).setName("卡片显示").setHeading();
    new Setting(this.containerEl)
      .setName("词根提示")
      .addToggle(toggle => toggle
        .setValue(this.plugin.store.memoryHints)
        .onChange(async value => {
          this.plugin.setMemoryHints(value);
          await this.plugin.store.flush();
        }));
    new Setting(this.containerEl)
      .setName("显示音标")
      .setDesc("在单词卡片分隔线处显示音标")
      .addToggle(toggle => toggle
        .setValue(this.plugin.store.showPhonetic)
        .onChange(async value => {
          this.plugin.setShowPhonetic(value);
          await this.plugin.store.flush();
        }));
    new Setting(this.containerEl)
      .setName("第一行显示")
      .setDesc("卡片第一行显示单词或语块 (语块即意群)")
      .addDropdown(dropdown => dropdown
        .addOptions(TOP_LINE_MODES)
        .setValue(this.plugin.store.topLine)
        .onChange(async value => {
          this.plugin.setTopLine(value);
          await this.plugin.store.flush();
        }));
    for (const { key, label } of AUTO_CARD_CATEGORIES) {
      new Setting(this.containerEl).setName(label).setHeading();
      new Setting(this.containerEl)
        .setName("自动展示卡片")
        .addToggle(toggle => toggle
          .setValue(this.plugin.store.autoCardsEnabled(key))
          .onChange(async value => {
            this.plugin.store.setAutoCards(key, value);
            await this.plugin.store.flush();
          }));
    }
  }
}

module.exports = { MemoryCardsSettingTab };
