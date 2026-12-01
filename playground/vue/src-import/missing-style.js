for (const button of document.querySelectorAll('button[data-component]')) {
  button.addEventListener('click', () => {
    import(/* @vite-ignore */ button.dataset.component).catch(() => {})
  })
}
