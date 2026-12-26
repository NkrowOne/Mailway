/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Superficies: fondo de la aplicación y tarjetas.
        mesa: 'rgb(var(--mesa) / <alpha-value>)',
        hoja: 'rgb(var(--hoja) / <alpha-value>)',
        'hoja-2': 'rgb(var(--hoja-2) / <alpha-value>)',
        'hoja-3': 'rgb(var(--hoja-3) / <alpha-value>)',
        // Texto: principal, secundario y metadatos.
        tinta: 'rgb(var(--tinta) / <alpha-value>)',
        'tinta-2': 'rgb(var(--tinta-2) / <alpha-value>)',
        'tinta-3': 'rgb(var(--tinta-3) / <alpha-value>)',
        // Tinta de Nubimio como color de identidad: acción principal, enlaces
        // y navegación activa. El cian del cursor no es un color de la
        // interfaz: solo existe como `cursor` (guion del logotipo y marca de
        // «aquí estás»), nunca como texto.
        marca: 'rgb(var(--marca) / <alpha-value>)',
        'marca-hondo': 'rgb(var(--marca-hondo) / <alpha-value>)',
        'marca-claro': 'rgb(var(--marca-claro) / <alpha-value>)',
        // Texto del botón principal y lo que va de noche en los dos aspectos.
        'sobre-marca': 'rgb(var(--sobre-marca) / <alpha-value>)',
        noche: 'rgb(var(--noche) / <alpha-value>)',
        cursor: 'rgb(var(--cursor) / <alpha-value>)',
        // Estados: el único color que califica un dato.
        normal: 'rgb(var(--normal) / <alpha-value>)',
        vigilar: 'rgb(var(--vigilar) / <alpha-value>)',
        fuera: 'rgb(var(--fuera) / <alpha-value>)',
        curso: 'rgb(var(--curso) / <alpha-value>)',
        'normal-fondo': 'rgb(var(--normal-fondo) / <alpha-value>)',
        'vigilar-fondo': 'rgb(var(--vigilar-fondo) / <alpha-value>)',
        'fuera-fondo': 'rgb(var(--fuera-fondo) / <alpha-value>)',
        'curso-fondo': 'rgb(var(--curso-fondo) / <alpha-value>)',
        'normal-vivo': 'rgb(var(--normal-vivo) / <alpha-value>)',
        'vigilar-vivo': 'rgb(var(--vigilar-vivo) / <alpha-value>)',
        'fuera-vivo': 'rgb(var(--fuera-vivo) / <alpha-value>)',
        'curso-vivo': 'rgb(var(--curso-vivo) / <alpha-value>)',
      },
      borderColor: {
        DEFAULT: 'var(--regla)',
        regla: 'var(--regla)',
        'regla-fuerte': 'var(--regla-fuerte)',
        campo: 'var(--campo)',
      },
      fontFamily: {
        ui: ['"Figtree Variable"', 'system-ui', 'sans-serif'],
        codigo: ['"IBM Plex Mono"', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        // Escala cómoda: cuerpo de 15 px con interlineado amplio.
        micro: ['0.75rem', { lineHeight: '1rem' }],
        sm: ['0.8125rem', { lineHeight: '1.1875rem' }],
        base: ['0.9375rem', { lineHeight: '1.4375rem' }],
        campo: ['var(--letra-campo)', { lineHeight: '1.4' }],
        md: ['1rem', { lineHeight: '1.5rem' }],
        lg: ['1.125rem', { lineHeight: '1.625rem' }],
        xl: ['1.3125rem', { lineHeight: '1.75rem' }],
        '2xl': ['1.5rem', { lineHeight: '1.9375rem' }],
        '3xl': ['1.75rem', { lineHeight: '2.1875rem' }],
        '4xl': ['2.125rem', { lineHeight: '2.5625rem' }],
      },
      height: {
        // Lo que se rellena y se pulsa: src/medidas.css, la misma escala que la web y Skyway.
        campo: 'var(--alto-campo)',
        mini: 'var(--alto-mini)',
      },
      minHeight: {
        campo: 'var(--alto-campo)',
        mini: 'var(--alto-mini)',
        fila: 'var(--alto-fila)',
      },
      borderRadius: {
        lg: 'var(--radio-campo)',
        // Estados, contadores y etiquetas.
        chip: '0.375rem',
      },
      boxShadow: {
        suave: 'var(--sombra-suave)',
        boton: 'var(--sombra-boton)',
        flotante: 'var(--sombra-flotante)',
      },
      keyframes: {
        aparecer: {
          '0%': { transform: 'translateY(4px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
      },
      animation: {
        aparecer: 'aparecer 200ms cubic-bezier(0.16, 1, 0.3, 1) both',
      },
    },
  },
  plugins: [],
};
