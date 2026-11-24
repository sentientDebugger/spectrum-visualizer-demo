import './style.css';
import { showStartOverlay } from './ui/StartOverlay';

async function main(): Promise<void> {
  await showStartOverlay();

  // Phase 1+: create the AudioEngine here, inside the user gesture.
  // Phase 3+: create the Stage and start the render loop.
}

void main();
