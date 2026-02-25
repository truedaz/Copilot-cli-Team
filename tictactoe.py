#!/usr/bin/env python3
"""
Simple command-line Tic-Tac-Toe.
Run: python tictactoe.py
Controls: Enter a number 1-9 to place your mark (cells numbered left-to-right, top-to-bottom).
Enter 'q' to quit.
"""

def print_board(board):
    print()
    for i in range(3):
        row = [board[3*i + j] if board[3*i + j] != ' ' else str(3*i + j + 1) for j in range(3)]
        print(' ' + ' | '.join(row))
        if i < 2:
            print('---+---+---')
    print()


def check_win(board, player):
    wins = [(0,1,2),(3,4,5),(6,7,8),(0,3,6),(1,4,7),(2,5,8),(0,4,8),(2,4,6)]
    return any(all(board[i] == player for i in combo) for combo in wins)


def is_full(board):
    return all(cell != ' ' for cell in board)


def main():
    board = [' '] * 9
    current = 'X'
    while True:
        print_board(board)
        move = input(f"Player {current}, choose a cell (1-9) or 'q' to quit: ").strip().lower()
        if move in ('q', 'quit'):
            print('Goodbye!')
            break
        if not move.isdigit():
            print('Please enter a number 1-9.')
            continue
        pos = int(move) - 1
        if pos < 0 or pos >= 9:
            print('Please enter a number between 1 and 9.')
            continue
        if board[pos] != ' ':
            print('Cell already taken, choose another.')
            continue
        board[pos] = current
        if check_win(board, current):
            print_board(board)
            print(f'Player {current} wins!')
            break
        if is_full(board):
            print_board(board)
            print("It's a tie!")
            break
        current = 'O' if current == 'X' else 'X'


if __name__ == '__main__':
    main()
