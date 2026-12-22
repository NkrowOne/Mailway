#!/usr/bin/perl
# Une la entrada y la salida estándar con un socket de salida.py. Lo ejecuta
# ncat por cada conexión que llega a 127.0.0.1 dentro de mailway-traslado:
# imapsync y el cliente HTTP solo saben hablar por TCP.
#
#   puente.pl <socket> [dirección]
use strict;
use warnings;
use IO::Select;
use IO::Socket::UNIX;

my ( $ruta, $ip ) = @ARGV;
my $salida = IO::Socket::UNIX->new( Peer => $ruta ) or exit 1;
binmode $_ for \*STDIN, \*STDOUT, $salida;

sub escribir {
    my ( $a, $datos ) = @_;
    while ( length $datos ) {
        my $n = syswrite $a, $datos;
        exit 1 if !defined $n;
        substr $datos, 0, $n, q{};
    }
    return;
}

if ( defined $ip ) {
    escribir( $salida, "$ip\n" );
    # De uno en uno: detrás de «OK» puede venir ya el saludo del servidor.
    my $respuesta = q{};
    while ( $respuesta !~ /\n\z/ ) {
        sysread( $salida, $respuesta, 1, length $respuesta ) or exit 1;
    }
    exit 1 if $respuesta ne "OK\n";
}

my $lecturas = IO::Select->new( \*STDIN, $salida );
while ( $lecturas->count ) {
    for my $de ( $lecturas->can_read ) {
        my $n = sysread $de, my $datos, 65_536;
        if ($n) {
            escribir( $de == $salida ? \*STDOUT : $salida, $datos );
            next;
        }
        exit 0 if $de == $salida;
        # El cliente ha terminado de enviar: aún puede recibir.
        $lecturas->remove($de);
        shutdown $salida, 1;
    }
}
