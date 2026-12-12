const code = location.hash.slice(1);
history.replaceState(null, '', '/');
if (/^[a-f0-9]{64}$/.test(code)) {
  document.forms[0].elements.code.value = code;
  document.querySelector('button').disabled = false;
} else {
  document.querySelector('form').textContent = 'Запросите новую ссылку через /connect в личке бота.';
}
