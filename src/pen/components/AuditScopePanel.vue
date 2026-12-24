<script setup lang="ts">
import {
  parseRegexRuleInput,
  parseTagRuleInput,
  PROTECTED_TAG_PRESETS,
  sanitizeTagName,
  SHIELD_REGEX_PRESETS,
  summarizeAuditScope,
  WHITELIST_TAG_PRESETS,
} from '@pen/api/fullAuditCore.js';
import {
  penSettings,
  type ProtectedTagGroup,
  type ProtectedTagItem,
  type ShieldRegexItem,
} from '@pen/api/settings';
import Icon from '@pen/components/Icon.vue';
import ModalMask from '@pen/components/ModalMask.vue';
import { computed, ref } from 'vue';

const emit = defineEmits<{
  (event: 'toast', message: string): void;
}>();

const whitelistInput = ref('');
const protectedTagInput = ref('');
const shieldRegexInput = ref('');

const newGroupModalOpen = ref(false);
const newGroupName = ref('');
const groupManagerOpen = ref(false);

const editingProtectedTag = ref<ProtectedTagItem | null>(null);
const editingShieldRegex = ref<ShieldRegexItem | null>(null);

const scope = computed(() => penSettings.auditScope);
const summary = computed(() => summarizeAuditScope(scope.value));

function notify(msg: string): void {
  emit('toast', msg);
}

/* —— 一级：目标正文标签（白名单） —— */
function addWhitelistFromInput(): void {
  const parsed = parseTagRuleInput(whitelistInput.value);
  if (!parsed.ok) {
    notify(parsed.error || '标签格式无效');
    return;
  }
  upsertWhitelistTag(parsed.tag, parsed.label);
  whitelistInput.value = '';
}

function upsertWhitelistTag(tag: string, label: string): void {
  const existing = scope.value.whitelistTags.find(
    item => item.tag.toLowerCase() === tag.toLowerCase(),
  );
  if (existing) {
    existing.enabled = true;
    if (label && label !== tag) existing.label = label;
    notify(`已启用目标正文标签 <${existing.tag}>`);
    return;
  }
  scope.value.whitelistTags.push({
    id: `wl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    tag,
    label: label || tag,
    enabled: true,
  });
  notify(`已添加目标正文标签 <${tag}>`);
}

function removeWhitelistTag(id: string): void {
  const idx = scope.value.whitelistTags.findIndex(item => item.id === id);
  if (idx >= 0) scope.value.whitelistTags.splice(idx, 1);
}

/* —— 二级 A：内部保护子标签（剥离 + 分组） —— */
function targetGroupForNewProtectedTag(): ProtectedTagGroup {
  if (!scope.value.protectedGroups.length) {
    scope.value.protectedGroups.push({
      id: 'grp-default',
      name: '默认分组',
      enabled: true,
      collapsed: false,
    });
  }
  const openEnabled = scope.value.protectedGroups.find(g => g.enabled && !g.collapsed);
  return openEnabled ?? scope.value.protectedGroups[0];
}

function tagsInGroup(groupId: string): ProtectedTagItem[] {
  return scope.value.protectedTags.filter(item => item.groupId === groupId);
}

function addProtectedTagFromInput(): void {
  const parsed = parseTagRuleInput(protectedTagInput.value, '标签范围');
  if (!parsed.ok) {
    notify(parsed.error || '保护标签格式无效');
    return;
  }
  upsertProtectedTag(parsed.tag, parsed.label);
  protectedTagInput.value = '';
}

function upsertProtectedTag(tag: string, label: string): void {
  const existing = scope.value.protectedTags.find(
    item => item.tag.toLowerCase() === tag.toLowerCase(),
  );
  if (existing) {
    existing.enabled = true;
    if (label && label !== tag) existing.label = label;
    const grp = scope.value.protectedGroups.find(g => g.id === existing.groupId);
    if (grp) {
      grp.enabled = true;
      grp.collapsed = false;
    }
    notify(`已启用保护子标签 <${existing.tag}>`);
    return;
  }
  const grp = targetGroupForNewProtectedTag();
  grp.collapsed = false;
  scope.value.protectedTags.push({
    id: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    tag,
    label: label || '标签范围',
    groupId: grp.id,
    enabled: true,
  });
  notify(`已添加保护子标签 <${tag}> 到「${grp.name}」`);
}

function removeProtectedTag(id: string): void {
  const idx = scope.value.protectedTags.findIndex(item => item.id === id);
  if (idx >= 0) scope.value.protectedTags.splice(idx, 1);
}

function openEditProtectedTag(item: ProtectedTagItem): void {
  editingProtectedTag.value = JSON.parse(JSON.stringify(item));
}

function saveEditProtectedTag(): void {
  const draft = editingProtectedTag.value;
  if (!draft) return;
  const cleanTag = sanitizeTagName(draft.tag);
  if (!cleanTag) {
    notify('请输入有效的标签名');
    return;
  }
  const target = scope.value.protectedTags.find(item => item.id === draft.id);
  if (target) {
    target.tag = cleanTag;
    target.label = draft.label.trim() || '标签范围';
    target.groupId = draft.groupId;
    target.enabled = draft.enabled;
  }
  editingProtectedTag.value = null;
  notify('保护子标签已更新');
}

function openNewGroupModal(): void {
  newGroupName.value = '';
  newGroupModalOpen.value = true;
}

function createProtectedGroup(): void {
  const name = newGroupName.value.trim();
  if (!name) {
    notify('请输入分组名称');
    return;
  }
  scope.value.protectedGroups.unshift({
    id: `grp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    enabled: true,
    collapsed: false,
  });
  newGroupModalOpen.value = false;
  notify(`已新建分组「${name}」`);
}

function removeProtectedGroup(groupId: string): void {
  if (scope.value.protectedGroups.length <= 1) {
    notify('至少需要保留一个分组');
    return;
  }
  const idx = scope.value.protectedGroups.findIndex(g => g.id === groupId);
  if (idx < 0) return;
  const fallback = scope.value.protectedGroups.find(g => g.id !== groupId);
  if (fallback) {
    for (const tag of scope.value.protectedTags) {
      if (tag.groupId === groupId) tag.groupId = fallback.id;
    }
  }
  scope.value.protectedGroups.splice(idx, 1);
  notify('已删除分组（组内标签已移入其余分组）');
}

/* —— 二级 B：内部美化与特殊块正则屏蔽 —— */
function addShieldRegexFromInput(): void {
  const parsed = parseRegexRuleInput(shieldRegexInput.value);
  if (!parsed.ok) {
    notify(parsed.error || '正则格式无效');
    return;
  }
  upsertShieldRegex(parsed.pattern, parsed.name);
  shieldRegexInput.value = '';
}

function upsertShieldRegex(pattern: string, name: string): void {
  const existing = scope.value.shieldRegexes.find(item => item.pattern === pattern);
  if (existing) {
    existing.enabled = true;
    notify(`已启用屏蔽正则「${existing.name}」`);
    return;
  }
  scope.value.shieldRegexes.push({
    id: `rx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name || '自定义屏蔽块',
    pattern,
    enabled: true,
  });
  notify(`已添加屏蔽正则「${name}」`);
}

function removeShieldRegex(id: string): void {
  const idx = scope.value.shieldRegexes.findIndex(item => item.id === id);
  if (idx >= 0) scope.value.shieldRegexes.splice(idx, 1);
}

function openEditShieldRegex(item: ShieldRegexItem): void {
  editingShieldRegex.value = JSON.parse(JSON.stringify(item));
}

function saveEditShieldRegex(): void {
  const draft = editingShieldRegex.value;
  if (!draft) return;
  const check = parseRegexRuleInput(draft.pattern);
  if (!check.ok) {
    notify(check.error || '正则表达式无效');
    return;
  }
  const target = scope.value.shieldRegexes.find(item => item.id === draft.id);
  if (target) {
    target.name = draft.name.trim() || '自定义屏蔽块';
    target.pattern = draft.pattern.trim();
    target.enabled = draft.enabled;
  }
  editingShieldRegex.value = null;
  notify('屏蔽正则已更新');
}
</script>

<template>
  <div class="bby-scope-root">
    <div class="bby-scope-banner">
      {{ summary.bannerText }}
    </div>

    <!-- 一级：目标正文标签（白名单） -->
    <section class="bby-scope-section">
      <div class="bby-scope-sec-head">
        <div class="bby-scope-sec-title-wrap">
          <span class="bby-scope-level-pill">一级</span>
          <span class="bby-scope-sec-title">目标正文标签（白名单）</span>
          <span class="bby-scope-count">{{ scope.whitelistTags.length }}</span>
        </div>
      </div>
      <p class="bby-scope-desc">
        仅提取并审读这些标签内部的正文；全部关闭或留空时默认对整条消息生效（若当前楼层不含白名单标签也会安全回退整楼）。
      </p>

      <div class="bby-scope-add-bar">
        <button
          class="bby-scope-add-plus"
          type="button"
          title="添加目标正文标签"
          @click="addWhitelistFromInput"
        >
          <Icon name="plus" />
        </button>
        <input
          v-model="whitelistInput"
          class="bby-scope-add-input"
          type="text"
          spellcheck="false"
          placeholder="输入目标标签，例如 context 或 <context>//正文（回车添加）"
          @keydown.enter.prevent="addWhitelistFromInput"
        />
      </div>

      <div class="bby-scope-quick-row">
        <span class="bby-scope-quick-label">一键填入：</span>
        <button
          v-for="preset in WHITELIST_TAG_PRESETS"
          :key="preset.tag"
          type="button"
          class="bby-scope-quick-chip"
          @click="upsertWhitelistTag(preset.tag, preset.label)"
        >
          {{ preset.chip }}
        </button>
      </div>

      <ul v-if="scope.whitelistTags.length" class="bby-scope-item-list">
        <li
          v-for="item in scope.whitelistTags"
          :key="item.id"
          class="bby-scope-item"
          :class="{ 'is-off': !item.enabled }"
        >
          <button
            type="button"
            class="bby-toggle-pill"
            :class="{ 'is-on': item.enabled }"
            role="switch"
            :aria-checked="item.enabled"
            @click="item.enabled = !item.enabled"
          >
            <span class="bby-toggle-knob"></span>
          </button>
          <div class="bby-scope-item-main" @click="item.enabled = !item.enabled">
            <strong>{{ item.label }}</strong>
            <code>&lt;{{ item.tag }}&gt; ... &lt;/{{ item.tag }}&gt;</code>
          </div>
          <div class="bby-scope-item-actions">
            <button
              type="button"
              class="bby-icon-mini bby-danger-hover"
              title="删除"
              @click="removeWhitelistTag(item.id)"
            >
              <Icon name="trash" />
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- 二级：内部保护子标签（剥离） -->
    <section class="bby-scope-section">
      <div class="bby-scope-sec-head">
        <div class="bby-scope-sec-title-wrap">
          <span class="bby-scope-level-pill">二级</span>
          <span class="bby-scope-sec-title">内部保护子标签（剥离）</span>
          <span class="bby-scope-count">{{ scope.protectedTags.length }}</span>
        </div>
        <div class="bby-scope-sec-tools">
          <button type="button" class="bby-text-action" @click="openNewGroupModal">
            <Icon name="plus" /> 新建分组
          </button>
          <button type="button" class="bby-text-action" @click="groupManagerOpen = true">
            <Icon name="settings" /> 分组管理
          </button>
        </div>
      </div>
      <p class="bby-scope-desc">
        从目标正文内部跳过这些子标签，自动识别带属性、自闭合、跨行与同名嵌套标签（支持中英文标签）。
      </p>

      <div class="bby-scope-add-bar">
        <button
          class="bby-scope-add-plus"
          type="button"
          title="添加保护子标签"
          @click="addProtectedTagFromInput"
        >
          <Icon name="plus" />
        </button>
        <input
          v-model="protectedTagInput"
          class="bby-scope-add-input"
          type="text"
          spellcheck="false"
          placeholder="输入保护标签，例如 status 或 <status>//状态栏（回车添加）"
          @keydown.enter.prevent="addProtectedTagFromInput"
        />
      </div>

      <div class="bby-scope-quick-row">
        <span class="bby-scope-quick-label">一键保护：</span>
        <button
          v-for="preset in PROTECTED_TAG_PRESETS"
          :key="preset.tag"
          type="button"
          class="bby-scope-quick-chip"
          @click="upsertProtectedTag(preset.tag, preset.label)"
        >
          {{ preset.chip }}
        </button>
      </div>

      <div class="bby-scope-group-list">
        <div
          v-for="group in scope.protectedGroups"
          :key="group.id"
          class="bby-scope-group"
          :class="{ 'is-group-off': !group.enabled }"
        >
          <div class="bby-scope-group-head">
            <button
              type="button"
              class="bby-scope-group-toggle"
              @click="group.collapsed = !group.collapsed"
            >
              <Icon
                name="chevron"
                class="bby-scope-group-caret"
                :class="{ 'is-collapsed': group.collapsed }"
              />
              <span class="bby-scope-group-name">{{ group.name }}</span>
              <span class="bby-scope-count">{{ tagsInGroup(group.id).length }}</span>
            </button>
            <button
              type="button"
              class="bby-toggle-pill"
              :class="{ 'is-on': group.enabled }"
              role="switch"
              :aria-checked="group.enabled"
              :title="group.enabled ? '关闭整组保护标签' : '开启整组保护标签'"
              @click="group.enabled = !group.enabled"
            >
              <span class="bby-toggle-knob"></span>
            </button>
          </div>

          <ul v-if="!group.collapsed && tagsInGroup(group.id).length" class="bby-scope-item-list bby-scope-group-items">
            <li
              v-for="item in tagsInGroup(group.id)"
              :key="item.id"
              class="bby-scope-item"
              :class="{ 'is-off': !group.enabled || !item.enabled }"
            >
              <button
                type="button"
                class="bby-toggle-pill"
                :class="{ 'is-on': item.enabled && group.enabled }"
                role="switch"
                :aria-checked="item.enabled"
                @click="item.enabled = !item.enabled"
              >
                <span class="bby-toggle-knob"></span>
              </button>
              <div class="bby-scope-item-main" @click="item.enabled = !item.enabled">
                <strong>{{ item.label }}</strong>
                <code>&lt;{{ item.tag }}&gt; ... &lt;/{{ item.tag }}&gt;</code>
              </div>
              <div class="bby-scope-item-actions">
                <button
                  type="button"
                  class="bby-icon-mini"
                  title="编辑此标签"
                  @click="openEditProtectedTag(item)"
                >
                  <Icon name="pen" />
                </button>
                <button
                  type="button"
                  class="bby-icon-mini bby-danger-hover"
                  title="删除"
                  @click="removeProtectedTag(item.id)"
                >
                  <Icon name="trash" />
                </button>
              </div>
            </li>
          </ul>
          <p v-else-if="!group.collapsed" class="bby-scope-empty">本分组暂无保护标签。</p>
        </div>
      </div>
    </section>

    <!-- 二级：内部美化与特殊块正则屏蔽 -->
    <section class="bby-scope-section">
      <div class="bby-scope-sec-head">
        <div class="bby-scope-sec-title-wrap">
          <span class="bby-scope-level-pill">二级</span>
          <span class="bby-scope-sec-title">内部美化与特殊块正则屏蔽</span>
          <span class="bby-scope-count">{{ scope.shieldRegexes.length }}</span>
        </div>
      </div>
      <p class="bby-scope-desc">
        屏蔽正文里的生图提示词、注释、状态框等非正文片段，使其完全不参与逐段审读（写回楼层时 100% 原样保留）。
      </p>

      <div class="bby-scope-add-bar">
        <button
          class="bby-scope-add-plus"
          type="button"
          title="添加屏蔽正则"
          @click="addShieldRegexFromInput"
        >
          <Icon name="plus" />
        </button>
        <input
          v-model="shieldRegexInput"
          class="bby-scope-add-input"
          type="text"
          spellcheck="false"
          placeholder="输入正则，例如 image###[\s\S]*?###//生图块（回车添加）"
          @keydown.enter.prevent="addShieldRegexFromInput"
        />
      </div>

      <div class="bby-scope-quick-row">
        <span class="bby-scope-quick-label">一键屏蔽：</span>
        <button
          v-for="preset in SHIELD_REGEX_PRESETS"
          :key="preset.name"
          type="button"
          class="bby-scope-quick-chip"
          @click="upsertShieldRegex(preset.pattern, preset.name)"
        >
          {{ preset.chip }}
        </button>
      </div>

      <ul v-if="scope.shieldRegexes.length" class="bby-scope-item-list">
        <li
          v-for="item in scope.shieldRegexes"
          :key="item.id"
          class="bby-scope-item"
          :class="{ 'is-off': !item.enabled }"
        >
          <button
            type="button"
            class="bby-toggle-pill"
            :class="{ 'is-on': item.enabled }"
            role="switch"
            :aria-checked="item.enabled"
            @click="item.enabled = !item.enabled"
          >
            <span class="bby-toggle-knob"></span>
          </button>
          <div class="bby-scope-item-main" @click="item.enabled = !item.enabled">
            <strong>{{ item.name }}</strong>
            <code>{{ item.pattern }}</code>
          </div>
          <div class="bby-scope-item-actions">
            <button
              type="button"
              class="bby-icon-mini"
              title="编辑此正则"
              @click="openEditShieldRegex(item)"
            >
              <Icon name="pen" />
            </button>
            <button
              type="button"
              class="bby-icon-mini bby-danger-hover"
              title="删除"
              @click="removeShieldRegex(item.id)"
            >
              <Icon name="trash" />
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- 新建分组弹窗 -->
    <ModalMask :open="newGroupModalOpen" @close="newGroupModalOpen = false">
      <div v-if="newGroupModalOpen" class="bby-modal" role="dialog" aria-modal="true" aria-label="新建保护分组">
        <header class="bby-modal-head">
          <span class="bby-modal-title">新建保护标签分组</span>
          <button class="bby-icon-mini" type="button" @click="newGroupModalOpen = false">
            <Icon name="close" />
          </button>
        </header>
        <label class="bby-modal-field">
          <span class="bby-modal-label">分组名称</span>
          <input
            v-model="newGroupName"
            class="bby-input"
            type="text"
            placeholder="例如：正文装饰 / 状态栏 / 小剧场"
            @keydown.enter.prevent="createProtectedGroup"
          />
        </label>
        <div class="bby-modal-foot">
          <span></span>
          <button class="bby-button bby-primary" type="button" @click="createProtectedGroup">
            <Icon name="check" /> 创建分组
          </button>
        </div>
      </div>
    </ModalMask>

    <!-- 分组管理弹窗 -->
    <ModalMask :open="groupManagerOpen" @close="groupManagerOpen = false">
      <div v-if="groupManagerOpen" class="bby-modal" role="dialog" aria-modal="true" aria-label="分组管理">
        <header class="bby-modal-head">
          <span class="bby-modal-title">保护子标签分组管理</span>
          <button class="bby-icon-mini" type="button" @click="groupManagerOpen = false">
            <Icon name="close" />
          </button>
        </header>
        <div class="bby-scope-gm-list">
          <div v-for="grp in scope.protectedGroups" :key="grp.id" class="bby-scope-gm-row">
            <input v-model="grp.name" class="bby-input" type="text" placeholder="分组名称" />
            <span class="bby-scope-count">{{ tagsInGroup(grp.id).length }} 项</span>
            <button
              class="bby-icon-mini bby-danger-hover"
              type="button"
              title="删除此分组"
              :disabled="scope.protectedGroups.length <= 1"
              @click="removeProtectedGroup(grp.id)"
            >
              <Icon name="trash" />
            </button>
          </div>
        </div>
        <div class="bby-modal-foot">
          <button class="bby-button bby-btn-sm" type="button" @click="groupManagerOpen = false; openNewGroupModal()">
            <Icon name="plus" /> 新建分组
          </button>
          <button class="bby-button bby-primary" type="button" @click="groupManagerOpen = false">
            完成
          </button>
        </div>
      </div>
    </ModalMask>

    <!-- 编辑保护标签弹窗 -->
    <ModalMask :open="!!editingProtectedTag" @close="editingProtectedTag = null">
      <div v-if="editingProtectedTag" class="bby-modal" role="dialog" aria-modal="true" aria-label="编辑保护标签">
        <header class="bby-modal-head">
          <span class="bby-modal-title">编辑保护子标签</span>
          <button class="bby-icon-mini" type="button" @click="editingProtectedTag = null">
            <Icon name="close" />
          </button>
        </header>
        <label class="bby-modal-field">
          <span class="bby-modal-label">显示名称 / 备注</span>
          <input v-model="editingProtectedTag.label" class="bby-input" type="text" placeholder="如：状态栏 / 标签范围" />
        </label>
        <label class="bby-modal-field">
          <span class="bby-modal-label">标签名（不含尖括号）</span>
          <input v-model="editingProtectedTag.tag" class="bby-input bby-mono" type="text" spellcheck="false" placeholder="如：status 或 newspaper" />
        </label>
        <label class="bby-modal-field">
          <span class="bby-modal-label">所属分组</span>
          <select v-model="editingProtectedTag.groupId" class="bby-input bby-select">
            <option v-for="grp in scope.protectedGroups" :key="grp.id" :value="grp.id">
              {{ grp.name }}
            </option>
          </select>
        </label>
        <div class="bby-modal-foot">
          <span></span>
          <button class="bby-button bby-primary" type="button" @click="saveEditProtectedTag">
            <Icon name="check" /> 保存
          </button>
        </div>
      </div>
    </ModalMask>

    <!-- 编辑正则屏蔽弹窗 -->
    <ModalMask :open="!!editingShieldRegex" @close="editingShieldRegex = null">
      <div v-if="editingShieldRegex" class="bby-modal" role="dialog" aria-modal="true" aria-label="编辑屏蔽正则">
        <header class="bby-modal-head">
          <span class="bby-modal-title">编辑屏蔽正则</span>
          <button class="bby-icon-mini" type="button" @click="editingShieldRegex = null">
            <Icon name="close" />
          </button>
        </header>
        <label class="bby-modal-field">
          <span class="bby-modal-label">名称</span>
          <input v-model="editingShieldRegex.name" class="bby-input" type="text" placeholder="如：生图块" />
        </label>
        <label class="bby-modal-field">
          <span class="bby-modal-label">正则表达式</span>
          <input
            v-model="editingShieldRegex.pattern"
            class="bby-input bby-mono"
            type="text"
            spellcheck="false"
            placeholder="如：image###[\s\S]*?###"
          />
        </label>
        <div class="bby-modal-foot">
          <span></span>
          <button class="bby-button bby-primary" type="button" @click="saveEditShieldRegex">
            <Icon name="check" /> 保存
          </button>
        </div>
      </div>
    </ModalMask>
  </div>
</template>
