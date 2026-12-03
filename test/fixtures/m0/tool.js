import { defineTool } from '@deepseek-ai/dsh-tools';
const required = type => ({ type, required: true });
const target = { ...required('string'), enum: ['memory', 'user'] };
const strings = { type: 'array', items: { type: 'string' } };
const object = properties => ({ type: 'object', additionalProperties: false, properties });
const usage = { ...object({chars: required('integer'), limit: required('integer'), percent: required('integer')}), required: true };
export const tool = defineTool({
  name: 'memory', description: 'Scratch-only memory runtime probe',
  parameters: {
    target,
    operations: { ...required('array'), items: object({action:required('string'), content:{type:'string'}, old_text:{type:'string'}}) },
  },
  output: {
    schema: object({success: required('boolean'), changed: required('boolean'), target, staged: required('boolean'),
      usage: {...object({memory:usage,user:usage}), required:true}, summary:required('string'), entries:{...strings,required:true},
      error:required('string'), current_entries:strings, closest_entries:strings, overflow_chars:{type:'integer'}, duplicates:{type:'integer'}}),
    render: (_args, value) => [{type:'text',text:value.summary}],
  },
  async execute({target}) {
    return {success:true,changed:false,target,staged:false,usage:{memory:{chars:0,limit:3200,percent:0},user:{chars:0,limit:2000,percent:0}},summary:'M0 structured result',entries:[],error:''};
  },
  presentCall: ({target}) => ({card:'generic',title:'Memory '+target,kind:'edit'}),
});
