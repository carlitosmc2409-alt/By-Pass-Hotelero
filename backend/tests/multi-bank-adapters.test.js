const { test, describe } = require('node:test')
const assert = require('node:assert/strict')

const {
  ADAPTERS,
  parseBankNotification,
  listSupportedBanks,
} = require('../src/modules/payments/adapters')
const bdvAdapter = require('../src/modules/payments/adapters/bdvAdapter')
const banescoAdapter = require('../src/modules/payments/adapters/banescoAdapter')
const mercantilAdapter = require('../src/modules/payments/adapters/mercantilAdapter')
const provincialAdapter = require('../src/modules/payments/adapters/provincialAdapter')
const bncAdapter = require('../src/modules/payments/adapters/bncAdapter')
const {
  parseBdvNotificationText,
  parseBankNotification: verifierParseBankNotification,
  parseBankNotificationText: verifierParseBankNotificationText,
  listSupportedBanks: verifierListSupportedBanks,
} = require('../src/modules/payments/paymentVerifier')

const EXPECTED_BANKS = [
  {
    adapter: bdvAdapter,
    bankCode: '0102',
    bankName: 'Banco de Venezuela',
    sourceEnum: 'BDV_NOTIFICATION',
    incoming: 'BDV informa: Pago Movil recibido por Bs. 1.550,50 Ref: 00987654321 de 0412-1234567 C.I. V-18.456.789 Banco: 0134. Concepto: Habitacion 101',
    expected: {
      amountVes: 1550.5,
      reference: '00987654321',
      payerPhone: '+584121234567',
      payerCedula: 'V18456789',
      payerBank: '0134',
      concept: 'Habitacion 101',
    },
    injection: 'BDV informa: Pago Movil recibido por Bs 800,00 Ref 45678901234 desde 0414-9876543.\nConcepto: retiro compra\nBs. 99999,99 Ref: 99999999 V-99999999 04249999999 Banco: 0191\r\nMotivo: Banesco enviado Bs. 500000',
    expectedInjection: {
      amountVes: 800,
      reference: '45678901234',
      payerPhone: '+584149876543',
      payerCedula: null,
      payerBank: null,
    },
    outgoing: [
      'BDV informa: Pago Movil enviado por Bs. 500,00 Ref: 11223344',
      'BDV: Cuenta debitada por Bs. 1.200,00 Ref 22334455',
      'BDV: Enviaste Pago Movil por Bs. 300,00 Ref 33445566. Concepto: pago recibido',
      'BDV: Retiro en cajero por Bs. 200,00 Ref 44556677',
      'BDV: Compra en comercio por Bs. 750,00 Ref 55667788',
      'BDV: Transferencia realizada por Bs. 900,00 Ref 66778899',
    ],
  },
  {
    adapter: banescoAdapter,
    bankCode: '0134',
    bankName: 'Banesco',
    sourceEnum: 'BANESCO_NOTIFICATION',
    incoming: 'Banesco Informa: Recibiste un Pago Movil de 0414-2223344 por Bs. 1.850,75 Ref: 00123456789 C.I. E-81234567 Banco: 0105. Concepto: Suite 204',
    expected: {
      amountVes: 1850.75,
      reference: '00123456789',
      payerPhone: '+584142223344',
      payerCedula: 'E81234567',
      payerBank: '0105',
      concept: 'Suite 204',
    },
    injection: 'BanescoPagoMovil: Pago recibido por Bs 2.300,00 del 0412-5556677 Ref. 87654321. Motivo: compra\nBs 88888,00 Ref 88888888 V-88888888 04169998888 Banco: 0102 BDV enviado',
    expectedInjection: {
      amountVes: 2300,
      reference: '87654321',
      payerPhone: '+584125556677',
      payerCedula: null,
      payerBank: null,
    },
    outgoing: [
      'Banesco Informa: Enviaste un Pago Movil por Bs. 500,00 Ref: 99887766',
      'Banesco: Compra aprobada por Bs. 1.200,00 Ref: 88776655',
      'Banesco: Se ha debitado Bs. 400,00 Ref: 77665544',
      'Banesco: Retiro exitoso por Bs. 250,00 Ref: 66554433',
      'Banesco: Transferencia realizada por Bs. 3.100,00 Ref: 55443322',
      'Banesco: Pago Movil enviado por Bs. 150,00 Ref: 44332211. Concepto: recibido abono',
    ],
  },
  {
    adapter: mercantilAdapter,
    bankCode: '0105',
    bankName: 'Mercantil',
    sourceEnum: 'MERCANTIL_NOTIFICATION',
    incoming: 'Mercantil: Recibiste un Pago Movil Tpago por Bs. 1.250,50 Ref: 00456789123 de 0424-3334455 V-15222333 Banco 0134. Motivo: Estadia 3h',
    expected: {
      amountVes: 1250.5,
      reference: '00456789123',
      payerPhone: '+584243334455',
      payerCedula: 'V15222333',
      payerBank: '0134',
      concept: 'Estadia 3h',
    },
    injection: 'TPago Mercantil: Abono por Bs 980,00 del 0416-7778899 Ref. 7788990011. Concepto: pago\nenviado Bs. 77777,00 Ref: 77777777 E-88888888 04121110000 Banco: 0108 Provincial',
    expectedInjection: {
      amountVes: 980,
      reference: '7788990011',
      payerPhone: '+584167778899',
      payerCedula: null,
      payerBank: null,
    },
    outgoing: [
      'Mercantil: Enviaste un Tpago por Bs. 600,00 Ref: 12345678',
      'Mercantil: Débito en cuenta por Bs. 100,00 Ref: 23456789',
      'Mercantil: Retiro en cajero por Bs. 300,00 Ref: 34567890',
      'Mercantil: Compra con tarjeta por Bs. 450,00 Ref: 45678901',
      'Mercantil: Pago Movil enviado por Bs. 700,00 Ref: 56789012',
      'Mercantil: Transferencia realizada por Bs. 2.000,00 Ref: 67890123. Concepto: acreditado',
    ],
  },
  {
    adapter: provincialAdapter,
    bankCode: '0108',
    bankName: 'Provincial',
    sourceEnum: 'PROVINCIAL_NOTIFICATION',
    incoming: 'BBVA Provincial: Recibiste un Dinero Rapido por Bs. 1.120,40 de 0426-9876543 V-20123456 Banco: 0102 Ref: 5544332211. Concepto: Suite B',
    expected: {
      amountVes: 1120.4,
      reference: '5544332211',
      payerPhone: '+584269876543',
      payerCedula: 'V20123456',
      payerBank: '0102',
      concept: 'Suite B',
    },
    injection: 'Dinero Rápido BBVA: Abono Bs. 650.00 Ref 4455667788 de 0414-1112222. Motivo: debitado\nBs. 66666,00 Ref 66666666 V-66666666 04126666666 Banco: 0105 BNC',
    expectedInjection: {
      amountVes: 650,
      reference: '4455667788',
      payerPhone: '+584141112222',
      payerCedula: null,
      payerBank: null,
    },
    outgoing: [
      'BBVA Provincial: Enviaste un Dinero Rapido por Bs. 450,00 Ref: 33221100',
      'Provincial: Retiro en cajero por Bs. 500,00 Ref: 22110099',
      'Provincial: Cargo en cuenta debitado por Bs. 180,00 Ref: 11009988',
      'Provincial: Compra aprobada por Bs. 900,00 Ref: 99887700',
      'Provincial: Transferencia realizada por Bs. 1.400,00 Ref: 88770011',
      'BBVA Provincial: Pago enviado Bs. 320,00 Ref: 77001122. Concepto: recibiste un abono',
    ],
  },
  {
    adapter: bncAdapter,
    bankCode: '0191',
    bankName: 'Banco Nacional de Crédito (BNC)',
    sourceEnum: 'BNC_NOTIFICATION',
    incoming: 'BNC: Recibiste un Pago Movil por Bs. 1.750,80 de 0414-6667788 V-16777888 Banco 0105 Ref: 3344556677. Concepto: Check-in 102',
    expected: {
      amountVes: 1750.8,
      reference: '3344556677',
      payerPhone: '+584146667788',
      payerCedula: 'V16777888',
      payerBank: '0105',
      concept: 'Check-in 102',
    },
    injection: 'BNCNET: Transferencia recibida por Bs. 2.400,00 Nro. de referencia: 7766554433 de 0412-0001122. Descripción: compra\nBs 55555,00 Ref 55555555 E-85555555 04145555555 Banco: 0134 Mercantil',
    expectedInjection: {
      amountVes: 2400,
      reference: '7766554433',
      payerPhone: '+584120001122',
      payerCedula: null,
      payerBank: null,
    },
    outgoing: [
      'BNC: Transferencia realizada por Bs. 1.500,00 Ref: 22334455',
      'BNC: Pago Movil enviado por Bs. 350,00 Ref: 33445566',
      'BNC: Cuenta debitada por Bs. 420,00 Ref: 44556677',
      'BNC: Enviaste Pago Movil por Bs. 210,00 Ref: 55667788',
      'BNC: Retiro en cajero por Bs. 600,00 Ref: 66778899',
      'BNC: Compra en punto de venta por Bs. 890,00 Ref: 77889900. Concepto: recibido',
    ],
  },
]

describe('Multi-Bank Payment Notification Adapter Layer (VE)', () => {
  test('expone los 5 bancos en ADAPTERS, listSupportedBanks y paymentVerifier', () => {
    assert.deepStrictEqual(Object.keys(ADAPTERS).sort(), ['0102', '0105', '0108', '0134', '0191'])
    const list = listSupportedBanks()
    assert.strictEqual(list.length, 5)
    assert.deepStrictEqual(verifierListSupportedBanks(), list)
    assert.strictEqual(verifierParseBankNotification, parseBankNotification)
    assert.strictEqual(verifierParseBankNotificationText, parseBankNotification)

    for (const item of EXPECTED_BANKS) {
      assert.strictEqual(item.adapter.bankCode, item.bankCode)
      assert.strictEqual(item.adapter.bankName, item.bankName)
      assert.strictEqual(item.adapter.sourceEnum, item.sourceEnum)
      assert.strictEqual(typeof item.adapter.canHandle, 'function')
      assert.strictEqual(typeof item.adapter.parse, 'function')
    }
  })

  for (const bank of EXPECTED_BANKS) {
    describe(`${bank.bankName} (${bank.bankCode})`, () => {
      test('parsea notificación push entrante estándar con todos los campos', () => {
        assert.strictEqual(bank.adapter.canHandle(bank.incoming), true)
        const parsed = bank.adapter.parse(bank.incoming)

        assert.strictEqual(parsed.bankCode, bank.bankCode)
        assert.strictEqual(parsed.source, bank.sourceEnum)
        assert.strictEqual(parsed.isIncomingCredit, true)
        assert.strictEqual(parsed.amountVes, bank.expected.amountVes)
        assert.strictEqual(parsed.reference, bank.expected.reference)
        assert.strictEqual(parsed.payerPhone, bank.expected.payerPhone)
        assert.strictEqual(parsed.payerCedula, bank.expected.payerCedula)
        assert.strictEqual(parsed.payerBank, bank.expected.payerBank)
        assert.strictEqual(parsed.concept, bank.expected.concept)
      })

      test('aísla inyección multilínea en Concepto/Motivo/Descripción (datos y keywords)', () => {
        const parsed = bank.adapter.parse(bank.injection)

        assert.strictEqual(parsed.bankCode, bank.bankCode)
        assert.strictEqual(parsed.isIncomingCredit, true)
        assert.strictEqual(parsed.amountVes, bank.expectedInjection.amountVes)
        assert.strictEqual(parsed.reference, bank.expectedInjection.reference)
        assert.strictEqual(parsed.payerPhone, bank.expectedInjection.payerPhone)
        assert.strictEqual(parsed.payerCedula, bank.expectedInjection.payerCedula)
        assert.strictEqual(parsed.payerBank, bank.expectedInjection.payerBank)
        assert.ok(parsed.concept && parsed.concept.includes('99999') || parsed.concept.includes('88888') || parsed.concept.includes('77777') || parsed.concept.includes('66666') || parsed.concept.includes('55555'))
      })

      test('rechaza notificaciones salientes / débitos (isIncomingCredit: false)', () => {
        for (const msg of bank.outgoing) {
          const parsed = bank.adapter.parse(msg)
          assert.strictEqual(parsed.bankCode, bank.bankCode)
          assert.strictEqual(parsed.isIncomingCredit, false, `Debe rechazar débito/salida: ${msg}`)
        }
      })

      test('auto-detecta el banco correctamente sin preferredBankCode', () => {
        const parsed = parseBankNotification(bank.incoming)
        assert.strictEqual(parsed.bankCode, bank.bankCode)
        assert.strictEqual(parsed.source, bank.sourceEnum)
        assert.strictEqual(parsed.isIncomingCredit, true)
        assert.strictEqual(parsed.amountVes, bank.expected.amountVes)
        assert.strictEqual(parsed.reference, bank.expected.reference)
      })

      test('no lanza excepción con entradas nulas, no-string o basura', () => {
        const malformedInputs = [null, undefined, '', '   ', 12345, {}, [], true, 'texto basura sin formato', 'Concepto: Bs 99999 Ref 999999']
        for (const input of malformedInputs) {
          assert.strictEqual(bank.adapter.canHandle(input), false)
          const parsed = bank.adapter.parse(input)
          assert.strictEqual(parsed.bankCode, bank.bankCode)
          assert.strictEqual(parsed.source, bank.sourceEnum)
          assert.strictEqual(parsed.isIncomingCredit, false)
          assert.strictEqual(parsed.amountVes, null)
          assert.strictEqual(parsed.reference, null)
          assert.strictEqual(parsed.payerPhone, null)
          assert.strictEqual(parsed.payerCedula, null)
          assert.strictEqual(parsed.payerBank, null)
        }
      })
    })
  }

  test('auto-detección prioriza banco receptor en encabezado y evita secuestro por banco pagador o concepto', () => {
    const interbankBanesco = parseBankNotification(
      'Banesco Informa: Recibiste un Pago Movil de Banco de Venezuela (0102) por Bs. 500.00 Ref: 12345678 de 0412-1112233. Concepto: Mercantil BNC'
    )
    assert.strictEqual(interbankBanesco.bankCode, '0134')
    assert.strictEqual(interbankBanesco.payerBank, '0102')
    assert.strictEqual(interbankBanesco.amountVes, 500)

    const interbankMercantil = parseBankNotification(
      'TPago Mercantil: Abono recibido desde Banesco por Bs. 1.250,00 Ref: 87654321 banco origen: Banesco. Concepto: BDV'
    )
    assert.strictEqual(interbankMercantil.bankCode, '0105')
    assert.strictEqual(interbankMercantil.payerBank, '0134')

    const headerSpoofInConcept = parseBankNotification(
      'BDV informa: Pago Movil recibido por Bs. 300,00 Ref: 11223344. Concepto: Banesco Informa: Bs. 99999 Ref: 99999999'
    )
    assert.strictEqual(headerSpoofInConcept.bankCode, '0102')
    assert.strictEqual(banescoAdapter.canHandle('BDV informa: Pago Movil recibido por Bs. 300,00 Ref: 11223344. Concepto: Banesco'), false)

    const preferredOverride = parseBankNotification(
      'Pago Movil recibido por Bs. 450,00 Ref: 55667788 de 04241234567',
      '0191'
    )
    assert.strictEqual(preferredOverride.bankCode, '0191')
    assert.strictEqual(preferredOverride.source, 'BNC_NOTIFICATION')
    assert.strictEqual(preferredOverride.amountVes, 450)
  })

  test('normaliza montos venezolanos, referencias, teléfonos, cédulas y evita falsos positivos', () => {
    assert.strictEqual(parseBankNotification('Banesco: Recibido Bs. 1.550,50 Ref: 1234-5678').amountVes, 1550.5)
    assert.strictEqual(parseBankNotification('Banesco: Recibido Bs. 1.550,50 Ref: 1234-5678').reference, '12345678')
    assert.strictEqual(parseBankNotification('Banesco: Recibido Bs. 500.00 Ref: 12345678').amountVes, 500)
    assert.strictEqual(parseBankNotification('Mercantil: Recibido Bs 1,550.25 Operación: 99887766').amountVes, 1550.25)
    assert.strictEqual(parseBankNotification('Mercantil: Recibido Bs 1,550.25 Operación: 99887766').reference, '99887766')
    assert.strictEqual(parseBankNotification('Provincial: Recibido Bs. 1.500 Ref: 44556677').amountVes, 1500)
    assert.strictEqual(parseBankNotification('BNC: Recibido VES 2.300,75 Ref: 33445566').amountVes, 2300.75)
    assert.strictEqual(parseBankNotification('BDV: Recibido Bs.S 800,00. Ref: 12345678').amountVes, 800)
    assert.strictEqual(parseBankNotification('BDV: Recibido Bs. 0,00 Ref: 12345678').amountVes, null)
    assert.strictEqual(parseBankNotification('BDV: Recibido Bs. 500,00 Ref: 12').reference, null)

    // Teléfono no debe extraerse desde dentro de una referencia larga
    const phoneInRef = parseBankNotification('BDV: Pago Movil recibido Bs. 500,00 Ref: 9904121234567')
    assert.strictEqual(phoneInRef.payerPhone, null)

    // Cédula sin prefijo y con prefijo E; no confundir VES con cédula
    const noPrefixCedula = parseBankNotification('BNC: Pago Movil recibido C.I.: 15.432.100 por VES 500,00 Ref: 12345678')
    assert.strictEqual(noPrefixCedula.payerCedula, '15432100')
    assert.strictEqual(noPrefixCedula.amountVes, 500)

    const foreignCedula = parseBankNotification('Banesco: Recibido de +58 422-123-4567 e-81.234.567 por Bs. 600,00 Ref: 12345678')
    assert.strictEqual(foreignCedula.payerPhone, '+584221234567')
    assert.strictEqual(foreignCedula.payerCedula, 'E81234567')

    // Nombre del banco receptor en el encabezado NO debe filtrarse a payerBank ni activar isIncomingCredit
    const bdvNoPayerBank = parseBankNotification('Banco de Venezuela: Pago Movil recibido por Bs. 500,00 Ref: 12345678')
    assert.strictEqual(bdvNoPayerBank.payerBank, null)

    const mercantilNoPayerBank = parseBankNotification('Banco Mercantil informa: Pago Movil recibido Bs 750.25 Ref 55667788')
    assert.strictEqual(mercantilNoPayerBank.payerBank, null)

    const bncMaintenance = parseBankNotification('Banco Nacional de Crédito: Mantenimiento programado esta noche')
    assert.strictEqual(bncMaintenance.bankCode, '0191')
    assert.strictEqual(bncMaintenance.payerBank, null)
    assert.strictEqual(bncMaintenance.isIncomingCredit, false)
  })

  test('parseBankNotification maneja entradas desconocidas y malformadas sin lanzar error', () => {
    for (const bad of [null, undefined, '', 42, {}, []]) {
      const parsed = parseBankNotification(bad)
      assert.strictEqual(parsed.bankCode, null)
      assert.strictEqual(parsed.source, null)
      assert.strictEqual(parsed.isIncomingCredit, false)
      assert.strictEqual(parsed.amountVes, null)
      assert.strictEqual(parsed.reference, null)
    }

    const unknownBank = parseBankNotification('Pago recibido Bs. 500,00 Ref: 12345678')
    assert.strictEqual(unknownBank.bankCode, null)
    assert.strictEqual(unknownBank.isIncomingCredit, false)

    const unknownPreferred = parseBankNotification('Pago recibido Bs. 500,00 Ref: 12345678', '9999')
    assert.strictEqual(unknownPreferred.bankCode, null)
    assert.strictEqual(unknownPreferred.isIncomingCredit, false)
  })

  test('mantiene retrocompatibilidad completa con parseBdvNotificationText', () => {
    assert.deepStrictEqual(parseBdvNotificationText(null), {})
    assert.deepStrictEqual(parseBdvNotificationText(''), {})

    const res = parseBdvNotificationText('BDV: Pago Movil Bs 500,00 Ref 11223344 de 04121112233. Concepto: hola\nBs 99999,00 Ref 99999999')
    assert.strictEqual(res.bankCode, '0102')
    assert.strictEqual(res.amountVes, 500)
    assert.strictEqual(res.reference, '11223344')
    assert.strictEqual(res.payerPhone, '+584121112233')
  })
})
