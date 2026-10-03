import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './cn';

const button = cva(
  [
    'inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium',
    'transition-[background-color,border-color,color,opacity] duration-150',
    'disabled:pointer-events-none disabled:opacity-50',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0',
  ],
  {
    variants: {
      variant: {
        primary: 'bg-accent text-accent-contrast hover:opacity-90 active:opacity-80',
        secondary: 'bg-surface text-text border border-border hover:bg-surface-muted',
        ghost: 'text-muted hover:bg-surface-muted hover:text-text',
        danger: 'bg-danger text-accent-contrast hover:opacity-90',
        quiet: 'text-accent hover:bg-accent-soft',
      },
      size: {
        // 44 px on a phone (Apple's minimum for a finger), the compact size
        // where there is a mouse and room: see `desk` in globals.css.
        sm: 'h-11 rounded-xs px-3 text-sm desk:h-8 [&_svg]:size-4',
        md: 'h-11 rounded-sm px-4 text-sm desk:h-10 [&_svg]:size-4',
        lg: 'h-12 rounded-md px-5 text-base [&_svg]:size-5',
        icon: 'size-11 rounded-sm desk:size-10 [&_svg]:size-[18px]',
      },
      block: { true: 'w-full', false: '' },
    },
    defaultVariants: { variant: 'primary', size: 'md', block: false },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof button> {
  asChild?: boolean;
}

export function Button({ className, variant, size, block, asChild = false, ...props }: ButtonProps) {
  const Component = asChild ? Slot : 'button';
  return <Component className={cn(button({ variant, size, block }), className)} {...props} />;
}
