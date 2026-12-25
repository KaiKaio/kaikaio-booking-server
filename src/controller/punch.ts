import { Controller } from 'egg';

export default class PunchController extends Controller {
  async index() {
    const { ctx } = this;
    ctx.redirect('/public/punch.html');
  }

  async nodes() {
    const { ctx } = this;
    ctx.body = ctx.service.punch.getNodes();
  }

  async start() {
    const { ctx } = this;
    const { nodeId, retryInterval, timeout } = ctx.request.body;
    const result = await ctx.service.punch.start(nodeId, retryInterval, timeout);
    ctx.body = result;
  }

  async stop() {
    const { ctx } = this;
    ctx.service.punch.stop();
    ctx.body = { success: true };
  }

  async status() {
    const { ctx } = this;
    ctx.body = { status: ctx.service.punch.getStatus() };
  }

  async wsTicket() {
    const { ctx } = this;
    const store = (this.app as any).punchWsTickets;
    if (!store) {
      ctx.status = 503;
      ctx.body = { code: 503, msg: 'ticket store unavailable' };
      return;
    }
    const ticket = store.issue();
    ctx.body = { code: 200, msg: 'success', data: { ticket, ttl: 60 } };
  }
}
