export interface Profile {
  name: string;
  extensions: string[];
  onMutation?(file: string): void;
}
