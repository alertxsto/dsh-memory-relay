window.__ModuleLoader__.load({
  id: '@local/dsh-memory-m0',
  factory(require) {
    const React = require('react');
    function Probe({ form }) {
      const subscribe=React.useCallback(listener=>form.subscribe(listener),[form]);
      const snapshot = React.useSyncExternalStore(subscribe, ()=>form.getSnapshot());
      const [result, setResult] = React.useState('not tested');
      return React.createElement('div', {},
        React.createElement('h2', {}, 'Memory runtime probe'),
        React.createElement('pre', { id: 'memory-probe-snapshot' }, JSON.stringify(snapshot)),
        React.createElement('button', { onClick: async () => {
          try {
            const ops = [{ op:'set',path:['reviewEnabled'],value:true },{ op:'set',path:['reviewModel'],value:'fixture' }];
            const value = await form.mutate(ops,snapshot.revision);
            const stale = await form.mutate([{op:'set',path:['reviewModel'],value:'stale'}],snapshot.revision);
            setResult(JSON.stringify({value,stale}));
          } catch (error) { setResult(String(error)); }
        } }, 'Probe volatile update'),
        React.createElement('pre', { id: 'memory-probe-result' }, result));
    }
    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'memory', order: 40, label: 'Memory probe',
          inject: () => ({ form: ctx.configForms.get('dsh-memory') }),
        }, Probe));
      }
    };
  },
});
