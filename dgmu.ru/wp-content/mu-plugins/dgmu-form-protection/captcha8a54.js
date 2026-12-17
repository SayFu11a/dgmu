import 'vendor/altcha.min.js';
import 'vendor/ru.js';

function reset(form) {
    form?.querySelectorAll('altcha-widget').forEach(widget => widget.reset());
    form?.querySelectorAll('.dgmu-captcha__error').forEach(error => { error.hidden = true; });
}
window.dgmuFormProtection = {reset};

document.querySelectorAll('[data-dgmu-captcha]').forEach(box => {
    const widget = box.querySelector('altcha-widget');
    const error = box.querySelector('.dgmu-captcha__error');
    const form = box.closest('form');
    if (!form) return;
    let verified = false;
    widget.addEventListener('statechange', event => {
        verified = event.detail.state === 'verified';
        if (verified) error.hidden = true;
    });
    form.addEventListener('submit', event => {
        if (verified) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        error.textContent = 'Подтвердите, что вы не робот, перед отправкой формы.';
        error.hidden = false;
        (widget.shadowRoot || widget).querySelector('input[type="checkbox"],button,[role="checkbox"]')?.focus();
    }, {capture: true});
    form.addEventListener('reset', () => { verified = false; error.hidden = true; });
});

['wpcf7invalid', 'wpcf7spam', 'wpcf7mailfailed', 'wpcf7mailsent', 'wpcf7aborted'].forEach(name => {
    document.addEventListener(name, event => {
        const form = event.target.matches('form') ? event.target : event.target.querySelector('form');
        reset(form);
    });
});
