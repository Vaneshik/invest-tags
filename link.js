const code = location.hash.slice(1);
history.replaceState(null, '', '/');
const form=document.forms[0];
const button=form.querySelector('button');
const field=id=>document.getElementById(id);
if (/^[a-f0-9]{64}$/.test(code)) {
  form.elements.code.value = code;
  button.disabled = false;
} else {
  form.textContent = 'Запросите новую ссылку через /connect в личке бота.';
}
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if (button.disabled) return;
  button.disabled=true;
  button.textContent='Проверяем счета…';
  const body=new URLSearchParams(new FormData(form));
  form.reset();
  try {
    const res=await fetch('/connect',{method:'POST',body,redirect:'error'});
    if (!res.ok) {
      field('error').textContent=res.status>=500 ? 'Сервис временно недоступен. Проверьте /status у бота.' :
        (await res.text() || 'Запросите новую ссылку через /connect.');
      form.hidden=true;
      return;
    }
    const {count,stamp,dates,notified,username}=await res.json();
    field('delivery').textContent=notified?'Бот отправил подтверждение в личные сообщения.':
      'Подключение сохранено. Сообщение в Telegram доставить не удалось. Повторно вводить токен не нужно.';
    field('count').textContent=count;
    field('stamp').textContent='Первый снимок — '+stamp;
    field('month').textContent='с '+dates[0];
    field('year').textContent='с '+dates[1];
    field('back').href='https://t.me/'+encodeURIComponent(username);
    field('entry').hidden=true;
    field('done').hidden=false;
    field('done').querySelector('h1').focus();
    document.title='Счета подключены · Invest Tags';
  } catch {
    form.hidden=true;
    field('error').textContent='Связь прервалась. Проверьте /status в личке бота перед повторным подключением.';
  }
});
