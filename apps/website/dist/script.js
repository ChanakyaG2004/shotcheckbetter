const descriptions = { couple: '“A quiet moment together”', details: '“The little details of a wedding day”', celebration: '“Everyone celebrating together”' };
document.querySelectorAll('.query').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('.query').forEach((item) => {
      const selected = item === button;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    document.getElementById('demo-query').textContent = descriptions[button.dataset.query];
    const gallery = document.getElementById('gallery');
    const first = gallery.querySelector(`[data-photo="${button.dataset.query}"]`);
    gallery.prepend(first);
  });
});
