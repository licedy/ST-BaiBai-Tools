<script setup lang="ts">
import Icon from '@pen/components/Icon.vue';
import { ref } from 'vue';

const props = withDefaults(
  defineProps<{
    title: string;
    open?: boolean;
  }>(),
  { open: false },
);

const expanded = ref(props.open);
const scheduledFrames = new WeakMap<HTMLElement, number>();

function scheduleHeight(panel: HTMLElement, height: number): void {
  const previousFrame = scheduledFrames.get(panel);
  if (previousFrame !== undefined) window.cancelAnimationFrame(previousFrame);
  const frame = window.requestAnimationFrame(() => {
    scheduledFrames.delete(panel);
    panel.style.height = `${height}px`;
  });
  scheduledFrames.set(panel, frame);
}

function clearScheduledFrame(panel: HTMLElement): void {
  const frame = scheduledFrames.get(panel);
  if (frame !== undefined) window.cancelAnimationFrame(frame);
  scheduledFrames.delete(panel);
}

function beforeEnter(element: Element): void {
  const panel = element as HTMLElement;
  if (!panel.style.height) panel.style.height = '0px';
}

function enter(element: Element): void {
  const panel = element as HTMLElement;
  void panel.offsetHeight;
  scheduleHeight(panel, panel.scrollHeight);
}

function afterEnter(element: Element): void {
  const panel = element as HTMLElement;
  clearScheduledFrame(panel);
  panel.style.height = '';
}

function beforeLeave(element: Element): void {
  const panel = element as HTMLElement;
  panel.style.height = `${panel.getBoundingClientRect().height}px`;
}

function leave(element: Element): void {
  const panel = element as HTMLElement;
  void panel.offsetHeight;
  scheduleHeight(panel, 0);
}

function afterLeave(element: Element): void {
  const panel = element as HTMLElement;
  clearScheduledFrame(panel);
  panel.style.height = '';
}
</script>

<template>
  <section class="bby-collapsible" :class="{ 'is-open': expanded }">
    <button class="bby-collapsible-head" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
      <span class="bby-collapsible-title">{{ title }}</span>
      <slot name="badge" />
      <Icon name="chevron" class="bby-collapsible-chevron" />
    </button>
    <Transition
      name="bby-collapse"
      @before-enter="beforeEnter"
      @enter="enter"
      @after-enter="afterEnter"
      @before-leave="beforeLeave"
      @leave="leave"
      @after-leave="afterLeave"
    >
      <div v-show="expanded" class="bby-collapsible-outer">
        <div class="bby-collapsible-body">
          <slot />
        </div>
      </div>
    </Transition>
  </section>
</template>
