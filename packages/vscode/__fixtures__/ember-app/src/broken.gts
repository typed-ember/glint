import Component from '@glimmer/component';

interface comp {
  Args: {
    name?: 'one' | 'two';
    foo?: number
  }
}

export default class Demo extends Component<comp> {
  <template>{{this.args.name}}</template>
}
export const Row = <template>
  <table><template id="row"><tr></tr></template></table>
  {{!-- </template> --}}

  {{#if 1}}

  <Demo @name=""

  <Demo @name={{@name />

  <p>

  <p>after</p>
</template>;

  const a =;
