import './style.css';
import { InstancingCaseStudyApp } from './ui/app';

const root = document.querySelector<HTMLDivElement>('#app');
if (!root) {
  throw new Error('App root not found.');
}

void new InstancingCaseStudyApp(root).mount();
