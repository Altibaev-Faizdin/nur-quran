'use strict';

document.addEventListener('DOMContentLoaded', () => {
  if (typeof window.loadReciters === 'function') window.loadReciters();

  document.getElementById('quickPlayBtn')?.addEventListener('click', () => {
    if (typeof window.quickPlay === 'function') window.quickPlay();
  });
  document.getElementById('prevSurahBtn')?.addEventListener('click', () => {
    if (window.NoorAudioManager) window.NoorAudioManager.prev();
  });
  document.getElementById('plbtn')?.addEventListener('click', () => {
    if (window.NoorAudioManager) window.NoorAudioManager.togglePlay();
  });
  document.getElementById('nextSurahBtn')?.addEventListener('click', () => {
    if (window.NoorAudioManager) window.NoorAudioManager.next();
  });
  document.getElementById('stopSurahBtn')?.addEventListener('click', () => {
    if (typeof window.stopSurah === 'function') window.stopSurah();
  });
  document.getElementById('speedBtn')?.addEventListener('click', () => {
    if (typeof window.cycleAudioSpeed === 'function') window.cycleAudioSpeed();
  });
  document.getElementById('closeAudioBtn')?.addEventListener('click', () => {
    if (typeof window.closeAudio === 'function') window.closeAudio();
  });
  document.getElementById('seekSlider')?.addEventListener('input', () => {
    if (typeof window.seekAudio === 'function') window.seekAudio();
  });
});
