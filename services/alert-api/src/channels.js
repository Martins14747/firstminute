export class SmsAdapter {
  async send(_message) {
    throw new Error('SMS adapter not implemented');
  }
}

export class UssdAdapter {
  async createAlert(_request, _service) {
    throw new Error('USSD adapter not implemented');
  }
}

export class VoiceAdapter {
  async createAlert(_request, _service) {
    throw new Error('voice adapter not implemented');
  }
}

export class StubSmsAdapter extends SmsAdapter {
  constructor(log = (line) => process.stdout.write(`${line}\n`)) {
    super();
    this.log = log;
  }

  async send({ to }) {
    const masked = `${'*'.repeat(Math.max(0, to.length - 4))}${to.slice(-4)}`;
    this.log(JSON.stringify({ event: 'sms_stub', recipient: masked }));
  }
}

export class StubUssdAdapter extends UssdAdapter {
  async createAlert(request, service) {
    return service.createAlert(request);
  }
}

export class StubVoiceAdapter extends VoiceAdapter {
  async createAlert(request, service) {
    return service.createAlert(request);
  }
}
