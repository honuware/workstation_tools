// The site's only script: it asks the device for a passkey, when one is added and at a sign-off, and puts what the device
// answers in the form's hidden fields. It decides nothing. Plain JavaScript, as the browser runs it as it is.
const form = document.querySelector('form[data-passkeys]');
const says = form.querySelector('[data-says]');
const toBytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toText = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const known = () => form.dataset.passkeys.split(' ').filter(Boolean).map((id) => ({ type: 'public-key', id: toBytes(id) }));

const ask = {
  async add({ person, login, name }) {
    const { rawId, response } = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Review' },
        user: { id: new TextEncoder().encode(person), name: login, displayName: name },
        // Nothing is signed when a passkey is added: the code confirmed on the computer is what makes it count.
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        excludeCredentials: known(),
      },
    });
    return { passkey: toText(rawId), key: toText(response.getPublicKey()) };
  },
  async sign({ challenge }) {
    const { rawId, response } = await navigator.credentials.get({
      publicKey: { challenge: toBytes(challenge), allowCredentials: known(), userVerification: 'required' },
    });
    return { passkey: toText(rawId), client: toText(response.clientDataJSON), authenticator: toText(response.authenticatorData), signature: toText(response.signature) };
  },
};

let asking = false;
let answered = false;
form.addEventListener('submit', async (event) => {
  const button = event.submitter;
  const what = button && button.dataset.ask;
  if (!what || answered) return;
  event.preventDefault();
  if (asking) return;
  asking = true;
  says.hidden = true;
  try {
    const fields = await ask[what](button.dataset);
    for (const [name, value] of Object.entries(fields)) form.elements.namedItem(name).value = value;
    answered = true;
    form.requestSubmit(button);
  } catch (e) {
    says.textContent = e.name === 'NotAllowedError' ? "Your device didn't approve it: its prompt was closed, or it took too long. Nothing was sent. Try again."
      : e.name === 'InvalidStateError' ? 'This device has a passkey here already, or shares one with another device of yours.'
        : `This browser or device can't use a passkey here (${e.name}). Nothing was sent.`;
    says.hidden = false;
  } finally {
    asking = false;
    answered = false;
  }
});
