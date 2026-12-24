<script setup lang="ts">
import { penSettings } from '@pen/api/settings';
import Icon from '@pen/components/Icon.vue';
import { openQuickPenEntry } from '@pen/editButton';
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';

// 书签按 0.78 宽高比(竖长方),圆/方等边
const orbW = computed(() =>
  penSettings.orbShape === 'bookmark' ? Math.round(penSettings.orbSize * 0.78) : penSettings.orbSize,
);
const orbH = computed(() => penSettings.orbSize);
const SNAP_ZONE = 56;
const CLICK_SLOP = 6;
const POS_KEY = 'bby.orb.pos.v1';

type Dock = 'left' | 'right' | 'none';
interface OrbPos {
  dock: Dock;
  x: number;
  y: number;
}

function loadPos(): OrbPos {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<OrbPos>;
      if (p && (p.dock === 'left' || p.dock === 'right' || p.dock === 'none')) {
        return { dock: p.dock, x: Number(p.x) || 0, y: Number(p.y) || 0 };
      }
    }
  } catch {
    /* ignore */
  }
  return { dock: 'right', x: 0, y: Math.round(window.innerHeight * 0.45) };
}

const pos = reactive<OrbPos>(loadPos());
const dragging = ref(false);
const awake = ref(false);
let activePointer: number | null = null;
let startX = 0;
let startY = 0;
let moved = 0;
let grabDX = 0;
let grabDY = 0;

function clampToViewport(): void {
  const maxY = Math.max(0, window.innerHeight - orbH.value);
  pos.y = Math.min(Math.max(0, pos.y), maxY);
  if (pos.dock === 'none') {
    const maxX = Math.max(0, window.innerWidth - orbW.value);
    pos.x = Math.min(Math.max(0, pos.x), maxX);
  }
}

function savePos(): void {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    /* ignore */
  }
}

const orbStyle = computed(() => {
  const base: Record<string, string> = {
    top: `${pos.y}px`,
    width: `${orbW.value}px`,
    height: `${orbH.value}px`,
    '--orb-rest-opacity': String(penSettings.orbOpacity / 100),
    '--orb-icon-size': `${Math.round(penSettings.orbSize * 0.46)}px`,
  };
  const shown = dragging.value || awake.value;
  if (pos.dock === 'left') {
    base.left = '0px';
    base.transform = shown ? 'translateX(0)' : 'translateX(-58%)';
  } else if (pos.dock === 'right') {
    base.right = '0px';
    base.transform = shown ? 'translateX(0)' : 'translateX(58%)';
  } else {
    base.left = `${pos.x}px`;
    base.transform = 'translateX(0)';
  }
  return base;
});

const orbImage = computed(() => penSettings.orbImage.trim());

function currentLeft(): number {
  if (pos.dock === 'right') return window.innerWidth - orbW.value;
  if (pos.dock === 'left') return 0;
  return pos.x;
}

function onDown(e: PointerEvent) {
  activePointer = e.pointerId;
  dragging.value = true;
  moved = 0;
  startX = e.clientX;
  startY = e.clientY;
  grabDX = e.clientX - currentLeft();
  grabDY = e.clientY - pos.y;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}

function onMove(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== activePointer) return;
  moved = Math.max(moved, Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY));
  if (moved < CLICK_SLOP) return;
  pos.dock = 'none';
  pos.x = e.clientX - grabDX;
  pos.y = e.clientY - grabDY;
  clampToViewport();
}

function onUp(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== activePointer) return;
  dragging.value = false;
  activePointer = null;

  if (moved < CLICK_SLOP) {
    if (e.type === 'pointerup') openQuickPenEntry();
    return;
  }

  const left = pos.x;
  const right = window.innerWidth - (pos.x + orbW.value);
  if (left <= SNAP_ZONE) pos.dock = 'left';
  else if (right <= SNAP_ZONE) pos.dock = 'right';
  else pos.dock = 'none';
  clampToViewport();
  savePos();
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    openQuickPenEntry();
  }
}

const onResize = () => {
  clampToViewport();
  savePos();
};
onMounted(() => {
  clampToViewport();
  window.addEventListener('resize', onResize);
});
onUnmounted(() => window.removeEventListener('resize', onResize));
</script>

<template>
  <div
    class="bby-orb"
    :class="[`shape-${penSettings.orbShape}`, { 'is-dragging': dragging }]"
    :style="orbStyle"
    role="button"
    tabindex="0"
    aria-label="打开柏宝砚"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @pointerenter="awake = true"
    @pointerleave="awake = false"
    @focus="awake = true"
    @blur="awake = false"
    @keydown="onKey"
  >
    <img v-if="orbImage" :src="orbImage" class="bby-orb-img" alt="" draggable="false" />
    <Icon v-else name="pen" class="bby-orb-icon" />
  </div>
</template>
