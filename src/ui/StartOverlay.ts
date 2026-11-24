/**
 * Browsers refuse to start audio until the user interacts with the page
 * (autoplay policy). So we show a full-window overlay and only create or
 * resume the AudioContext after this promise resolves, inside the click's
 * call stack.
 */
export function showStartOverlay(): Promise<void> {
  return new Promise((resolve) => {
    // A real <button> gives keyboard access (Enter/Space) for free.
    const overlay = document.createElement('button');
    overlay.type = 'button';
    overlay.className = 'start-overlay';
    overlay.textContent = 'Click to start';

    overlay.addEventListener(
      'click',
      () => {
        overlay.remove();
        resolve();
      },
      { once: true },
    );

    document.body.append(overlay);
    overlay.focus();
  });
}
