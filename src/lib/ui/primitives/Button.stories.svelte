<script module>
import { defineMeta } from '@storybook/addon-svelte-csf';
import { expect, within } from 'storybook/test';
import { STORYBOOK_LABELS } from '#lib/domain/labels.ts';
import Button from './Button.svelte';

const { Story } = defineMeta({
	title: 'Primitives/Button',
	component: Button,
	tags: ['autodocs'],
});
</script>

<Story name="Primary">
  <Button variant="primary">{STORYBOOK_LABELS.button.primary}</Button>
</Story>

<Story name="Secondary">
  <Button variant="secondary">{STORYBOOK_LABELS.button.secondary}</Button>
</Story>

<Story name="Danger">
  <Button variant="danger">{STORYBOOK_LABELS.button.danger}</Button>
</Story>

<Story name="Ghost">
  <Button variant="ghost">{STORYBOOK_LABELS.button.ghost}</Button>
</Story>

<Story name="Success">
  <Button variant="success">{STORYBOOK_LABELS.button.success}</Button>
</Story>

<Story name="Outline">
  <Button variant="outline">{STORYBOOK_LABELS.button.outline}</Button>
</Story>

<Story name="Small">
  <Button variant="primary" size="sm">{STORYBOOK_LABELS.button.small}</Button>
</Story>

<Story name="Large">
  <Button variant="primary" size="lg">{STORYBOOK_LABELS.button.large}</Button>
</Story>

<Story name="Disabled">
  <Button variant="primary" disabled>{STORYBOOK_LABELS.button.disabled}</Button>
</Story>

<!--
  Loading (#2632 CX-DoR #9 NN/G #1 visibility of system status):
  loading=true で spinner + disabled + aria-busy="true" を強制し、クリック後に
  「処理中である」visible feedback を出す。再クリック誤動作防止の component 層回帰。
-->
<Story
  name="Loading"
  play={async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // loading=true の button は aria-busy="true" + disabled で一意。
    // role 単独だと docs view 等で複数 button が match するため属性で絞り込む。
    const btn = canvas.getByRole('button', { busy: true });
    await expect(btn).toBeDisabled();
    await expect(btn).toHaveAttribute('aria-busy', 'true');
  }}
>
  <Button variant="primary" loading>{STORYBOOK_LABELS.button.loading}</Button>
</Story>

<Story name="AllVariants">
  <div class="flex gap-2 flex-wrap items-center">
    <Button variant="primary">{STORYBOOK_LABELS.button.primary}</Button>
    <Button variant="secondary">{STORYBOOK_LABELS.button.secondary}</Button>
    <Button variant="danger">{STORYBOOK_LABELS.button.danger}</Button>
    <Button variant="ghost">{STORYBOOK_LABELS.button.ghost}</Button>
    <Button variant="success">{STORYBOOK_LABELS.button.success}</Button>
    <Button variant="outline">{STORYBOOK_LABELS.button.outline}</Button>
  </div>
</Story>

<Story name="AllSizes">
  <div class="flex gap-2 items-center">
    <Button variant="primary" size="sm">{STORYBOOK_LABELS.button.small}</Button>
    <Button variant="primary" size="md">{STORYBOOK_LABELS.button.medium}</Button>
    <Button variant="primary" size="lg">{STORYBOOK_LABELS.button.large}</Button>
  </div>
</Story>
