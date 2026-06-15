import { describe, expect, it } from 'vitest';
import { InstancingCaseStudyApp } from '../src/ui/app';

describe('case-study shell', () => {
  it('explains the capability requirement when WebGPU is unavailable', async () => {
    document.body.innerHTML = '<div id="app"></div>';
    const root = document.querySelector<HTMLDivElement>('#app');
    await new InstancingCaseStudyApp(root!).mount();

    expect(root!.querySelectorAll('[data-mode]')).toHaveLength(4);
    expect(root!.querySelector('#capability-banner')?.textContent).toContain('WebGPU unavailable');
    expect(root!.querySelector<HTMLButtonElement>('#run-benchmark')?.disabled).toBe(true);
    expect(root!.textContent).toContain('SSBO mode uses a true read-only storage buffer');
  });
});
